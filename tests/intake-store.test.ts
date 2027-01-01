import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import type * as Fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { intakeAddFieldsSchema, sourceKeyOf } from "../src/shared/intake";
import { IntakeStore, type IntakeClaim } from "../src/worker/intake-store";
import { acquireWorkLock } from "../src/worker/work-lock";
import { writeAtomic } from "../src/worker/atomic-write";

const trace = vi.hoisted(() => ({
  events: null as string[] | null, directory: "", unsupportedSync: false, afterIntakeList: null as null | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      if (trace.events && args[0] === trace.directory) {
        return {
          sync: async () => {
            trace.events?.push("directory-sync");
            if (trace.unsupportedSync) throw Object.assign(new Error("Unsupported directory fsync"), { code: "ENOTSUP" });
          },
          close: async () => {},
        } as Fs.FileHandle;
      }
      const handle = await fs.open(...args);
      if (trace.events) {
        const sync = handle.sync.bind(handle);
        handle.sync = async () => { trace.events?.push("file-sync"); await sync(); };
      }
      return handle;
    },
    readdir: async (path: string) => {
      const names = (await fs.readdir(path)).sort();
      if (basename(path) === "intake") await trace.afterIntakeList?.(path);
      return names;
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      trace.events?.push("rename");
      return fs.rename(...args);
    },
  };
});

const at = "2026-12-10T09:00:00.000Z";
const project = { projectId: "first", projectPath: "/repos/first", projectName: "First" };
const other = { projectId: "second", projectPath: "/repos/second", projectName: "Second" };
const repository = "acme/app";
const fields = intakeAddFieldsSchema.parse({ title: "Export Markdown", kind: "chore", goesTo: { workstream: "docs", block: "tri" } });
let dir: string;
let store: IntakeStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conductor-intake-"));
  store = new IntakeStore(dir);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("durable intake store", () => {
  it("syncs the staged file before rename and its directory afterward", async () => {
    trace.directory = dir;
    trace.events = [];
    try {
      await writeAtomic(join(dir, "record.json"), "durable", undefined, true);
      expect(trace.events).toEqual(["file-sync", "rename", "directory-sync"]);
      expect(await readFile(join(dir, "record.json"), "utf8")).toBe("durable");
    } finally { trace.events = null; }
  });

  it("publishes durable records on filesystems without directory fsync", async () => {
    trace.directory = dir;
    trace.events = [];
    trace.unsupportedSync = true;
    try {
      await writeAtomic(join(dir, "record.json"), "durable", undefined, true);
      expect(await readFile(join(dir, "record.json"), "utf8")).toBe("durable");
      expect(trace.events).toContain("directory-sync");
    } finally { trace.events = null; trace.unsupportedSync = false; }
  });

  it("retries a snapshot when a legacy writer changes active names without updating the revision", async () => {
    const entry = await store.bindRequest(project, "legacy-move", fields, null, at);
    const file = join(dir, "intake", `${entry.id}.json`);
    const holding = join(dir, "intake", `receipt-${entry.id}.json`);
    await rename(file, holding);
    trace.afterIntakeList = async () => {
      trace.afterIntakeList = null;
      const lock = await acquireWorkLock(dir);
      try { await rename(holding, file); } finally { await lock.release(); }
    };
    try {
      expect((await store.snapshot(project.projectId)).requests).toMatchObject([{ id: entry.id }]);
    } finally { trace.afterIntakeList = null; }
  });

  it("reads a project snapshot under the work lock", async () => {
    await store.bindRequest(project, "snapshot", fields, null, at);
    const lock = await acquireWorkLock(dir);
    try {
      await expect(store.snapshot(project.projectId)).rejects.toMatchObject({ name: "WorkLockBusyError" });
    } finally { await lock.release(); }
    expect((await store.snapshot(project.projectId)).requests).toHaveLength(1);
  });

  it("waits for a save that outlasts the short lock wait instead of failing the Inbox read", async () => {
    await store.bindRequest(project, "waiting", fields, null, at);
    const lock = await acquireWorkLock(dir);
    const read = store.snapshot(project.projectId);
    const release = new Promise((resolve) => setTimeout(resolve, 400)).then(() => lock.release());
    expect((await read).requests).toHaveLength(1);
    await release;
  });

  it("enumerates legacy history outside the lock and retries when the active inventory changes", async () => {
    await store.bindRequest(project, "before", fields, null, at);
    const history = await store.bindRequest(project, "history", fields, null, at);
    await rename(join(dir, "intake", `${history.id}.json`), join(dir, "intake", `receipt-${history.id}.json`));
    let changed = false;
    trace.afterIntakeList = async () => {
      await expect(readFile(join(dir, "work.lock", "owner.json"))).rejects.toMatchObject({ code: "ENOENT" });
      if (changed) return;
      changed = true;
      // Bind a new request under another worker's lock after the first inventory is captured.
      trace.afterIntakeList = null;
      await new IntakeStore(dir).bindRequest(project, "during", { ...fields, title: "During inventory" }, null, at);
    };
    try {
      expect((await store.snapshot(project.projectId)).requests.map(({ title }) => title).sort())
        .toEqual(["During inventory", fields.title]);
    } finally { trace.afterIntakeList = null; }
  });

  it("finds lower-case request ids", async () => {
    const entry = await store.bindRequest(project, "case", fields, null, at);
    expect(await store.getRequest(project.projectId, entry.id.toLowerCase())).toMatchObject({ id: entry.id });
  });

  it("reads legacy outcomes without writing and recovers a request whose attempt index was not written", async () => {
    const entry = await store.bindRequest(project, "interrupted", fields, null, at);
    const folder = join(dir, "intake");
    const names = await readdir(folder);
    await rm(join(dir, "intake-attempts"), { recursive: true });
    const restarted = new IntakeStore(dir);
    expect(await restarted.addOutcome(project.projectId, "interrupted")).toMatchObject({ state: "committed", request: { id: entry.id } });
    expect(await readdir(folder)).toEqual(names);
    expect(await restarted.listRequests(project.projectId)).toHaveLength(1);
    expect(await restarted.bindRequest(project, "interrupted", fields, null, at)).toMatchObject({ id: entry.id });
  });

  it("recovers a legacy receipt after restart", async () => {
    const entry = await store.bindRequest(project, "legacy", fields, null, at);
    await rename(join(dir, "intake", `${entry.id}.json`), join(dir, "intake", `receipt-${entry.id}.json`));
    await rm(join(dir, "intake-attempts"), { recursive: true });
    await rm(join(dir, "intake", "active-revision.json"));
    const restarted = new IntakeStore(dir);
    expect(await restarted.addOutcome(project.projectId, "legacy")).toMatchObject({ state: "committed", request: { id: entry.id } });
    expect(await restarted.bindRequest(project, "legacy", fields, null, at)).toMatchObject({ id: entry.id });
  });

  it("looks up indexed attempts without reading unrelated historical receipts", async () => {
    const entry = await store.bindRequest(project, "indexed", fields, null, at);
    await rename(join(dir, "intake", `${entry.id}.json`), join(dir, "intake", `receipt-${entry.id}.json`));
    await writeFile(join(dir, "intake", "receipt-I00000000.json"), "damaged");
    const restarted = new IntakeStore(dir);
    expect(await restarted.addOutcome(project.projectId, "indexed")).toMatchObject({ state: "committed", request: { id: entry.id } });
  });

  it("fences late create confirmation and failure from another worker after abandonment", async () => {
    const request = await store.bindRequest(project, "abandon", { ...fields, openIssue: true }, repository, at);
    await expect(store.abandon(project.projectId, request.id)).rejects.toMatchObject({ code: "request-not-in-flight" });
    await store.reserveCreate(project.projectId, request.id);
    const late = new IntakeStore(dir);
    const abandoned = await store.abandon(project.projectId, request.id);
    const issue = { number: 44, url: "https://github.com/acme/app/issues/44" };
    await expect(late.confirmCreate(project.projectId, request.id, issue, ["factory"])).rejects.toMatchObject({ code: "request-abandoned" });
    await expect(late.recordCreateFailure(project.projectId, request.id, "network", "late failure", true)).rejects.toMatchObject({ code: "request-abandoned" });
    expect(await late.addOutcome(project.projectId, "abandon")).toEqual(abandoned);
  });

  it("fails closed if the authoritative abandoned receipt is missing", async () => {
    const input = { ...fields, openIssue: true };
    const entry = await store.bindRequest(project, "lost-receipt", input, repository, at);
    await store.acknowledgeRequest(project.projectId, entry.id, entry.outbox.operationId);
    await store.reserveCreate(project.projectId, entry.id);
    await store.abandon(project.projectId, entry.id);
    await rm(join(dir, "intake", `receipt-${entry.id}.json`));
    const restarted = new IntakeStore(dir);
    await expect(restarted.addOutcome(project.projectId, "lost-receipt")).rejects.toMatchObject({ code: "intake-state-damaged" });
    await expect(restarted.bindRequest(project, "lost-receipt", input, repository, at)).rejects.toMatchObject({ code: "intake-state-damaged" });
    expect(await restarted.listRequests(project.projectId)).toEqual([]);
  });

  it("atomically binds concurrent attempts, rejects replacement fields, and retains an outcome after cleanup", async () => {
    expect(await store.addOutcome(project.projectId, "attempt")).toEqual({ state: "not-seen" });
    await mkdir(join(dir, "intake"), { recursive: true });
    let two: Awaited<ReturnType<IntakeStore["bindRequest"]>> | undefined;
    trace.afterIntakeList = async () => {
      trace.afterIntakeList = null;
      two = await new IntakeStore(dir).bindRequest(project, "attempt", fields, null, at);
    };
    let one;
    try { one = await store.bindRequest(project, "attempt", fields, null, at); }
    finally { trace.afterIntakeList = null; }
    expect(two?.id).toBe(one.id);
    expect(await store.listRequests(project.projectId)).toHaveLength(1);
    await expect(store.bindRequest(project, "attempt", { ...fields, details: "replacement" }, null, at)).rejects.toMatchObject({ code: "attempt-conflict" });
    expect(await store.addOutcome(other.projectId, "attempt")).toEqual({ state: "not-seen" });
    const separate = await store.bindRequest(other, "attempt", fields, null, at);
    expect(separate.id).not.toBe(one.id);
    expect(await store.getRequest(other.projectId, one.id)).toBeNull();
    expect(one.outbox).toMatchObject({ at, acknowledged: false, event: { text: "Request added: Export Markdown" } });

    const claim: IntakeClaim = {
      key: sourceKeyOf(project.projectId, { kind: "manual", requestId: one.id }),
      projectId: project.projectId, source: "manual", requestId: one.id, repository: null, issue: null,
      title: one.title, details: one.details, kind: one.kind, goesTo: one.goesTo, labels: [], at,
      itemId: null, auditAcknowledged: false, routeAcknowledged: false,
    };
    await store.bindClaim(claim);
    await store.recordClaimItem(claim.key, "W00000001");
    await store.acknowledgeClaim(claim.key, "auditAcknowledged");
    await store.acknowledgeClaim(claim.key, "routeAcknowledged");
    await expect(store.completeClaim(claim.key)).rejects.toMatchObject({ code: "claim-incomplete" });
    await store.acknowledgeRequest(project.projectId, one.id, one.outbox.operationId);
    await store.completeClaim(claim.key);

    const restarted = new IntakeStore(dir);
    expect(await restarted.listRequests(project.projectId)).toEqual([]);
    expect(await restarted.listClaims(project.projectId)).toEqual([]);
    const outcome = await restarted.addOutcome(project.projectId, "attempt");
    expect(outcome).toMatchObject({ state: "committed", request: { id: one.id, goesTo: fields.goesTo } });
    expect(await restarted.bindRequest(project, "attempt", fields, null, at)).toMatchObject({ id: one.id });
    expect(await restarted.listRequests(project.projectId)).toEqual([]);
  });

  it("grants one create owner and preserves an incomplete outcome and immutable marker after restart", async () => {
    const request = await store.bindRequest(project, "open", { ...fields, openIssue: true }, repository, at);
    // Exercise lock contention without racing an ordinary save against the default 80 ms retry budget.
    const lock = await acquireWorkLock(dir);
    let releaseFirst!: () => void;
    const firstMayProceed = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const firstStore = new IntakeStore(dir, { sleep: () => firstMayProceed });
    const first = firstStore.reserveCreate(project.projectId, request.id);
    let contended = false;
    const restarted = new IntakeStore(dir, { sleep: async () => {
      contended = true;
      await lock.release();
      releaseFirst();
      await first;
    } });
    const results = await Promise.all([first, restarted.reserveCreate(project.projectId, request.id)]);
    expect(contended).toBe(true);
    expect(results.map(({ granted }) => granted)).toEqual([true, false]);
    expect(await restarted.addOutcome(project.projectId, "open")).toMatchObject({ state: "incomplete", requestId: request.id });
    const issue = { number: 44, url: "https://github.com/acme/app/issues/44" };
    await restarted.confirmCreate(project.projectId, request.id, issue);
    expect(await restarted.reserveCreate(project.projectId, request.id)).toMatchObject({ granted: false });
    expect(await restarted.addOutcome(project.projectId, "open")).toMatchObject({ state: "committed", request: { issue, goesTo: fields.goesTo } });
  });

  it("persists independently confirmed, uncertain and unattempted Send results", async () => {
    const send = await store.bindSend(project.projectId, "send", repository, "factory", [44, 45, 46]);
    const first = await store.reserveSend(send, 44, false, at, await store.sendGeneration(send, 44));
    expect(first?.at).toBe(at);
    await store.recordSendResult(send, { number: 44, result: "error", error: "stale competing response" });
    await store.recordSendResult(send, { number: 44, result: "labelled" }, first!.operationId);
    expect(await store.reserveSend(send, 45, false, at, await store.sendGeneration(send, 45))).not.toBeNull();
    const restarted = new IntakeStore(dir);
    expect(await restarted.reserveSend(send, 45, false, at, await restarted.sendGeneration(send, 45))).toBeNull();
    expect(await restarted.sendOutcome(project.projectId, "send")).toEqual({ state: "incomplete", results: [
      { number: 44, result: "labelled" }, { number: 45, result: "uncertain" }, { number: 46, result: "unattempted" },
    ] });
    expect(await restarted.sendOutcome(other.projectId, "send")).toEqual({ state: "not-seen" });
    await expect(restarted.bindSend(project.projectId, "send", repository, "factory", [46])).rejects.toMatchObject({ code: "send-conflict" });
    const later = await restarted.bindSend(project.projectId, "later", repository, "factory", [45]);
    expect(await restarted.reserveSend(later, 45, false, at, await restarted.sendGeneration(later, 45))).toBeNull();
    expect((await restarted.listSends(project.projectId)).find((chunk) => chunk.sendId === "send")?.rows[0].intent).toEqual({ ...first, acknowledged: false });
  });

  it("rejects a stale absent label across restart while allowing a fresh observation after removal", async () => {
    const before = await store.bindSend(project.projectId, "before", repository, "FACTORY", [44]);
    const generation = await store.sendGeneration(before, 44);
    const winner = await store.bindSend(project.projectId, "winner", repository, "factory", [44]);
    const reservation = await store.reserveSend(winner, 44, false, at, generation);
    await store.recordSendResult(winner, { number: 44, result: "labelled" }, reservation!.operationId);

    const restarted = new IntakeStore(dir);
    await expect(restarted.reserveSend(before, 44, false, at, generation)).rejects.toMatchObject({ code: "send-observation-stale" });
    expect(await restarted.sendOutcome(project.projectId, before.sendId)).toEqual({
      state: "incomplete", results: [{ number: 44, result: "unattempted" }],
    });
    const independent = [
      await store.bindSend(other.projectId, "independent", repository, "factory", [44]),
      await store.bindSend(project.projectId, "different-repository", "acme/other", "factory", [44]),
      await store.bindSend(project.projectId, "different-label", repository, "another-label", [44]),
    ];
    for (const chunk of independent) expect(await restarted.reserveSend(chunk, 44, false, at, generation)).not.toBeNull();
    expect(await restarted.reserveSend(before, 44, false, at, await restarted.sendGeneration(before, 44))).not.toBeNull();
  });

  it("rejects unsafe and damaged state without replacing it", async () => {
    const intake = join(dir, "intake");
    await mkdir(intake);
    const file = join(intake, "I1234ABCD.json");
    await writeFile(file, "damaged\n");
    await expect(store.listRequests(project.projectId)).rejects.toMatchObject({ code: "intake-state-damaged" });
    expect(await readFile(file, "utf8")).toBe("damaged\n");
    await rm(intake, { recursive: true });
    const outside = join(dir, "outside");
    await mkdir(outside);
    await symlink(outside, intake, "junction");
    await expect(store.bindRequest(project, "attempt", fields, null, at)).rejects.toThrow(/unsafe/i);
  });

  it("does not report not-seen while the authoritative read lock is busy", async () => {
    const lock = await acquireWorkLock(dir);
    try {
      await expect(store.addOutcome(project.projectId, "attempt")).rejects.toMatchObject({ name: "WorkLockBusyError" });
    } finally { await lock.release(); }
  });
});
