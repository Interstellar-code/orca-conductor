import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { isWorkItemId } from "../shared/factory-ids";
import { workstreamIdSchema } from "../shared/factory-settings";
import { validateFactoryPaths, validateStateFile, workLockDir } from "../shared/paths";
import { PROJECT_DIR } from "../shared/team";
import { isTimestamp, WORK_ITEM_STATUSES } from "../shared/work-items";
import { parseFlow } from "../shared/workstream-flow";
import type { ImpactItem, WorkstreamImpact } from "../shared/workstream-impact";
import { syncDirectory, writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";
import { holdsFlowLease, type FlowLease, type WorkItems } from "./work-items";
import { assertWorkstreamWriteAdmitted, workstreamDeleteJournalDir as journalDir, workstreamDeleteKey as pathKey } from "./work-lock";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const scope = z.strictObject({ projectId: z.string().min(1), projectPath: z.string().refine(isAbsolute), id: workstreamIdSchema });
const item = z.strictObject({
  itemId: z.string().refine(isWorkItemId), label: z.string(), title: z.string(), status: z.enum(WORK_ITEM_STATUSES),
  blockId: z.string().nullable(), blockTitle: z.string().nullable(),
  effect: z.enum(["returns-to-inbox", "goes-to-resets", "taken-over", "edited-block"]),
  takenOver: z.literal(true).optional(), liveRunId: z.string().nullable(),
});
const journalSchema = scope.extend({
  operationId: z.uuid(), at: z.string().refine(isTimestamp), original: z.string(), expect: digest,
  impact: z.strictObject({
    token: digest, items: z.array(item), rules: z.array(z.strictObject({ ruleId: z.string(), effect: z.literal("left-pointing-here") })),
    crossLinks: z.array(z.strictObject({ workstream: z.string(), workstreamName: z.string(), blockId: z.string(), blockTitle: z.string(), linkId: z.string(), effect: z.literal("left-dangling") })),
  }),
  step: z.int().nonnegative(),
  complete: z.boolean(),
});
type Journal = z.infer<typeof journalSchema>;
type Scope = z.infer<typeof scope>;
type StartDelete = Scope & { operationId: string; at: string; original: string; expect: string; impact: WorkstreamImpact };
const moves = (row: ImpactItem) => row.effect === "returns-to-inbox" || row.effect === "goes-to-resets";
function managedPath(root: string | undefined, dir: string, folders: readonly string[], file?: string): boolean {
  if (!validateFactoryPaths(root, dir)) return false;
  for (const folder of folders) {
    dir = join(dir, folder);
    if (!validateFactoryPaths(undefined, dir)) return false;
  }
  return file === undefined || validateStateFile(join(dir, file));
}
const key = ({ projectId, operationId }: Pick<Journal, "projectId" | "operationId">) => pathKey([projectId, operationId]);

export class WorkstreamDeletes {
  constructor(private readonly namespace: string, private readonly stateRoot: string | undefined,
    private readonly items: Pick<WorkItems, "applyWorkstreamDelete">, private readonly events: Pick<EventLog, "appendOnce">) {}

  private check(lease: FlowLease): void {
    if (!holdsFlowLease(lease, workLockDir(this.namespace))) throw new Error("Workstream deletion needs the live namespace lock.");
  }

  private async read(operation: string): Promise<Journal | null> {
    if (!managedPath(this.stateRoot, this.namespace, [journalDir, operation])) return null;
    try {
      managedPath(this.stateRoot, this.namespace, [journalDir, operation], "journal.json");
      const journal = journalSchema.parse(JSON.parse(await readFile(join(this.namespace, journalDir, operation, "journal.json"), "utf8")));
      if (key(journal) !== operation || !parseFlow(journal.original).ok
        || journal.step > this.total(journal) || journal.complete !== (journal.step === this.total(journal))) {
        throw new Error("Inconsistent workstream deletion journal.");
      }
      return journal;
    } catch (error) {
      throw new Error(`Cannot read workstream deletion journal ${operation}.`, { cause: error });
    }
  }

  private total(journal: Journal): number {
    return 3 + journal.impact.items.filter(moves).length + journal.impact.items.filter(row => row.effect === "returns-to-inbox").length;
  }

  private async publish(journal: Journal, admit?: () => void): Promise<void> {
    const parent = join(this.namespace, journalDir);
    if (!managedPath(this.stateRoot, this.namespace, [journalDir])) {
      await mkdir(join(this.namespace, journalDir), { mode: 0o700 });
      await syncDirectory(this.namespace);
    }
    const stage = await mkdtemp(join(parent, ".new-"));
    try {
      const pending = join(stage, "pending");
      await mkdir(pending, { mode: 0o700 });
      const markers = [
        ["project", journal.projectId, journal.id], ["path", journal.projectPath, journal.id],
        ...journal.impact.items.map(row => ["item", row.itemId]),
      ];
      for (const marker of markers) await writeAtomic(join(pending, pathKey(marker)), "", undefined, true);
      await writeAtomic(join(stage, "journal.json"), JSON.stringify(journal), undefined, true);
      admit?.();
      await rename(stage, join(parent, key(journal)));
      await syncDirectory(parent);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  private async checkpoint(journal: Journal): Promise<void> {
    const operation = key(journal);
    managedPath(this.stateRoot, this.namespace, [journalDir, operation], "journal.json");
    await writeAtomic(join(this.namespace, journalDir, operation, "journal.json"), JSON.stringify(journalSchema.parse(journal)), undefined, true);
  }

  async retry(lease: FlowLease, input: Scope & { operationId: string; expect: string }, admit?: () => void) {
    this.check(lease);
    const journal = await this.read(key(input));
    if (!journal) return null;
    if (journal.id !== input.id || journal.projectPath !== input.projectPath || journal.expect !== input.expect) {
      throw new Error("This delete operation belongs to a different workstream or confirmation.");
    }
    admit?.();
    return this.apply(lease, journal);
  }

  async start(lease: FlowLease, input: StartDelete, admit?: () => void) {
    this.check(lease);
    const previous = await this.retry(lease, input, admit);
    if (previous) return previous;
    if (!parseFlow(input.original).ok) throw new Error("Cannot delete a damaged workstream file.");
    const journal = journalSchema.parse({ ...input, step: 0, complete: false });
    await assertWorkstreamWriteAdmitted(this.namespace, this.stateRoot, { ...journal, workstream: journal.id });
    for (const row of journal.impact.items) await assertWorkstreamWriteAdmitted(this.namespace, this.stateRoot, row);
    admit?.();
    await this.publish(journal, admit);
    return this.apply(lease, journal);
  }

  hasJournals(): boolean {
    return managedPath(this.stateRoot, this.namespace, [journalDir]);
  }

  async replay(lease: FlowLease, resolve: (projectId: string) => Promise<string | null>): Promise<void> {
    this.check(lease);
    if (!this.hasJournals()) return;
    for (const file of (await readdir(join(this.namespace, journalDir))).sort()) {
      if (!/^[a-f0-9]{64}$/.test(file)) continue;
      const journal = await this.read(file);
      if (!journal) continue;
      if (journal.complete) {
        await this.clearAdmission(file);
        continue;
      }
      if (await resolve(journal.projectId) !== journal.projectPath) throw new Error("The project for a pending workstream deletion is unavailable.");
      await this.apply(lease, journal);
    }
  }

  private async clearAdmission(operation: string): Promise<void> {
    if (!managedPath(this.stateRoot, this.namespace, [journalDir, operation, "pending"])) return;
    const dir = join(this.namespace, journalDir, operation);
    await rm(join(dir, "pending"), { recursive: true, force: true });
    await syncDirectory(dir);
  }

  private async apply(lease: FlowLease, journal: Journal) {
    const operation = key(journal);
    const project = pathKey(journal.projectId);
    const backup = `${journal.id}.${journal.at.replaceAll(":", "-")}.${operation}.flow.json`;
    const keptAt = join(this.namespace, "deleted-flows", project, backup);
    const targetDir = join(journal.projectPath, PROJECT_DIR, "workstreams");
    const target = join(targetDir, `${journal.id}.flow.json`);
    const affected = journal.impact.items.filter(moves);
    const returned = affected.filter(row => row.effect === "returns-to-inbox");
    const total = 3 + affected.length + returned.length;
    const step = async (position: number, action: () => Promise<void>) => {
      if (position < journal.step) return;
      try {
        await action();
        const complete = position + 1 === total;
        await this.checkpoint({ ...journal, step: position + 1, complete });
        journal.step = position + 1;
        journal.complete = complete;
      } catch (error) {
        throw new Error(`Workstream delete ${journal.operationId} stopped at step ${position + 1}.`, { cause: error });
      }
    };
    await step(0, async () => {
      managedPath(this.stateRoot, this.namespace, ["deleted-flows", project], backup);
      await mkdir(dirname(keptAt), { recursive: true, mode: 0o700 });
      await syncDirectory(this.namespace);
      await syncDirectory(dirname(dirname(keptAt)));
      if (managedPath(this.stateRoot, this.namespace, ["deleted-flows", project], backup)) {
        if (await readFile(keptAt, "utf8") !== journal.original) throw new Error("Workstream backup does not match the journal.");
      } else await writeAtomic(keptAt, journal.original, undefined, true);
    });
    let position = 1;
    for (const row of affected) {
      await step(position++, async () => {
        const effect = row.effect;
        if (effect !== "returns-to-inbox" && effect !== "goes-to-resets") throw new Error("Invalid delete effect.");
        await this.items.applyWorkstreamDelete(lease, { ...journal, operation, itemId: row.itemId, effect,
          takenOver: row.takenOver, workstream: journal.id, now: journal.at, note: `Workstream ${journal.id} deleted` });
      });
    }
    await step(position++, async () => {
      await this.events.appendOnce(`workstream-delete:${operation}`, { kind: "you", action: "settings-changed", actor: "user",
        projectId: journal.projectId, text: `Deleted workstream ${journal.id}`, data: { kind: "workstream-deleted", workstream: journal.id } }, journal.at, lease);
    });
    for (const row of returned) {
      await step(position++, async () => {
        await this.events.appendOnce(`workstream-delete:${operation}:${row.itemId}`, { kind: "conductor", action: "returned-to-inbox",
          actor: "conductor", projectId: journal.projectId, itemId: row.itemId, text: `Returned ${row.label} to the Inbox`, data: { block: null } }, journal.at, lease);
      });
    }
    await step(position, async () => {
      if (managedPath(undefined, journal.projectPath, [PROJECT_DIR, "workstreams"], `${journal.id}.flow.json`)) {
        if (await readFile(target, "utf8") !== journal.original) throw new Error("The workstream changed on disk during deletion.");
        await unlink(target);
        await syncDirectory(targetDir);
      }
    });
    await this.clearAdmission(operation);
    return { keptAt, returned: returned.map(({ itemId, label, title }) => ({ itemId, label, title })) };
  }
}
