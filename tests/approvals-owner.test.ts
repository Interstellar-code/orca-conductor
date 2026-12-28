import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { ShimResponse } from "../src/shared/ipc";
import { dataDir, socketPath } from "../src/shared/paths";
import { checkTeam } from "../src/shared/team";
import type { ApprovalsView, GrantRequestView } from "../src/shared/views";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import type { Api } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, OWNER_ACTION_NAMES, OWNER_PANEL_NAMES } from "../src/worker/approval-grants";
import type { ClientDeps } from "../src/worker/client";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

// A newly registered owner name must not be added to either generic surface.
const separated: Record<Extract<(typeof OWNER_PANEL_NAMES)[number], keyof Api | keyof ClientDeps>, never> = {};
const projectId = "owner-test-project";
const terminalId = "term_legacy";
const at = "2026-12-10T12:00:00.000Z";
const trusted = { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };
const foreign = { panel: { surface: "panel", contributionId: "foreign-panel" } };
const support = FLOW_PRESETS.find(({ id }) => id === "support")!.flow;
const parsedTeam = checkTeam({ version: 1, name: "Test team", mode: "team", lead: { agent: "claude" },
  roles: [{ name: "builder", agent: "claude", folders: [], instructions: "Build" }] });
if (!parsedTeam.ok) throw new Error(parsedTeam.errors.join("\n"));
const { team } = parsedTeam;
const offlineIntake = { github: { enabled: false } };
const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
const notify = vi.fn();
let home: string;
let root: string;
let namespace: string;
let socket: string;
let items: WorkItems;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(process.getuid ? "/tmp" : tmpdir(), "owner-test-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  root = join(home, "project");
  const workerRoot = await realpath(fileURLToPath(new URL("../src", import.meta.url)));
  namespace = dataDir(workerRoot, process.platform, home);
  socket = socketPath(workerRoot, process.platform, home);
  await mkdir(join(home, ".orca-conductor"), { mode: 0o700 });
  await mkdir(join(root, ".conductor", "workstreams"), { recursive: true });
  await writeFile(join(root, ".conductor", "workstreams", "support.flow.json"), JSON.stringify(support));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: offlineIntake }));
  const seed = new Store(namespace);
  await seed.load();
  // Retention is unrelated to owner actions; its startup write may otherwise race removal of the temporary home.
  const retainedAt = new Date().toISOString();
  await writeFile(join(namespace, "retention-state.json"), JSON.stringify({
    lastRunAt: retainedAt, lastOkAt: retainedAt, removed: 0, bytes: 0, error: null,
  }), { mode: 0o600 });
  await seed.setLead({ terminalId, workspaceId: "ws", projectId, projectName: "Owner fixture", path: root,
    source: { kind: "inline" }, team, mode: null, locked: "team", roles: [], agentSessionId: null, createdAt: at, endedAt: null,
    brief: { brief: { title: "Legacy brief", goal: "Keep legacy confirmation", requirements: [], acceptance: [], constraints: [], outOfScope: [] },
      roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 0, at } });
  items = new WorkItems(namespace);
  const subscription = () => ({ dispose() {} });
  const worker: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async <T,>(method: string, input: unknown) => {
      switch (method) {
        case "project.list": return { projects: [{ id: projectId, name: "Owner fixture", kind: "folder", path: root, hostId: "local" }] } as T;
        case "workspace.list": return { workspaces: [] } as T;
        case "workspace.readContext": return null as T;
        case "terminal.sendText": notify(input); return { accepted: true } as T;
        case "settings.get": return { settings: {} } as T;
        default: return {} as T;
      }
    } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    panels: { post() {}, handle(name, handler) {
      if (handlers.has(name)) throw new Error(`Duplicate panel handler ${name}`);
      handlers.set(name, (input, context) => handler(input, context as Parameters<typeof handler>[1]));
      return { dispose() { handlers.delete(name); } };
    } },
    hooks: { on: subscription }, events: { on: subscription }, commands: { register: subscription }, log() {},
  };
  await activate(worker, { cliPath: join(home, "disabled-orca-cli") });
});

afterEach(async () => {
  await deactivate();
  handlers.clear();
  notify.mockClear();
  vi.unstubAllEnvs();
  if (home) await rm(home, { recursive: true, force: true });
});

// Real socket owned by this test's activated worker, never the running Orca app.
async function wire(command: string, input: unknown, agent = false): Promise<ShimResponse> {
  const client = connect(socket, () => client.write(`${JSON.stringify({ command, input, client: !agent,
    terminalId: agent ? terminalId : null, workspaceId: agent ? "ws" : null, userDataPath: null, cwd: root })}\n`));
  // Fail promptly if the socket does not answer; a normal response ends the stream immediately.
  client.setTimeout(1500, () => client.destroy(new Error(`No socket result for ${command}`)));
  client.setEncoding("utf8");
  let body = "";
  for await (const chunk of client) body += chunk;
  return JSON.parse(body);
}

const panel = async (name: string, input: unknown = {}, caller: unknown = trusted) => handlers.get(`api.${name}`)!(input, caller);
const scope = ["--project", projectId];
const pending = async () => await panel("pendingGrants") as GrantRequestView[];
const redeem = ({ requestId, code }: GrantRequestView, extra: Record<string, unknown> = {}) => wire("owner-action-redeem", { requestId, code, ...extra });

async function admit(title: string, kind: "chore" | "bug") {
  expect(await wire("intake", { args: ["add", title, "--kind", kind, ...scope], operationId: `add-${kind}` })).toMatchObject({ isError: false });
  const sweep = await wire("intake", { args: ["sweep", ...scope] });
  expect(sweep.isError, sweep.text).toBe(false);
  const item = (await items.all()).find((row) => row.title === title);
  if (!item) throw new Error(`Intake did not persist ${title}`);
  return item;
}

describe("approvals owner boundary on the activated worker", () => {
  it("only opens the fixed Conductor dashboard for the Factory Board", async () => {
    const run = vi.spyOn(OrcaAdapter.prototype, "runCli").mockResolvedValue(null);
    const board = { panel: { surface: "editor", contributionId: "factory-board" } };
    try {
      await expect(panel("openConductorPanel")).rejects.toThrow("only available in the Factory Board");
      await expect(panel("openConductorPanel", {}, { panel: { surface: "panel", contributionId: "factory-board" } })).rejects.toThrow("only available in the Factory Board");
      await expect(panel("openConductorPanel", {}, { panel: { surface: "editor", contributionId: "other-editor" } })).rejects.toThrow("only available in the Factory Board");
      await expect(panel("openConductorPanel", {}, null)).rejects.toThrow("only available in the Factory Board");
      expect(run).not.toHaveBeenCalled();

      await expect(panel("openConductorPanel", { panelId: "not-dashboard" }, board)).resolves.toBeNull();
      expect(run).toHaveBeenCalledExactlyOnceWith(["plugin", "open", "interstellar-code.conductor", "--panel", "dashboard"]);

      run.mockRejectedValueOnce(new Error("Sidebar unavailable."));
      await expect(panel("openConductorPanel", {}, board)).rejects.toThrow("Sidebar unavailable.");
    } finally {
      run.mockRestore();
    }
  });
  it("refuses every registry name over the real socket and denies unverified panel callers", async () => {
    expect(separated).toEqual({});
    for (const name of OWNER_ACTION_NAMES) {
      const handle = handlers.get(`api.${name}`);
      if (name === "gateDecide" || name === "retry" || name === "reopen") {
        expect(handle, `${name} is the retired raw gate handler`).toBeUndefined();
        continue;
      }
      if (!handle) throw new Error(`Missing verified panel handler: ${name}`);
      // Missing host context cannot be replaced by a proof-shaped input.
      for (const caller of [undefined, foreign, { panel: { ...trusted.panel, surface: "editor" } }]) {
        const result = await handle(trusted, caller) as { ok: boolean; code?: string; error?: string };
        expect(result.ok, `${name} accepted an unverified caller`).toBe(false);
        expect(result.code, name).toBe("GRANT_WRONG_SURFACE");
      }
    }
    for (const name of OWNER_PANEL_NAMES) {
      expect(await wire(name, trusted), name).toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
      expect(await wire(`api.${name}`, trusted, true), name).toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
    }
    expect(await wire("owner-action-request", { action: "resume", input: { projectId } }, true)).toMatchObject({ isError: true });
    await expect(panel("pendingGrants", {}, foreign)).resolves.toEqual([]);
    expect(await pending()).toEqual([]);
    const { events } = await new EventLog(namespace).list({ limit: 200 });
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ action: "approval-refused" })]));
  }, 15_000); // Dozens of audited socket calls; a loaded full run can pass the 5 s default.

  it("returns the card-specific refusal for an invalid queue request", async () => {
    await expect(panel("confirmBriefCard", { projectId })).resolves.toMatchObject({
      ok: false, code: "APPROVAL_SCOPE_MISMATCH", error: "unsupported",
      message: "Review the card and submit a valid owner request.",
    });
  });

  it("reports a stale brief without confirming it", async () => {
    const view = await panel("approvals", { projectId }) as ApprovalsView;
    const brief = view.cards.find((card) => card.kind === "brief")!;
    await expect(panel("confirmBriefCard", { projectId, cardId: brief.id, revision: "stale" })).resolves.toMatchObject({
      ok: false, error: "stale", message: "The card changed. Review it again.",
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("denies F7 socket and automatic rerouting of an owner wait, then rejects stale and substituted challenges", async () => {
    const item = await admit("Needs a route", "chore");
    expect(item.flow?.awaiting).toMatchObject({ kind: "route", code: "no-rule" });
    const snapshot = (await items.routeSnapshot(item.id))!;
    const ownerInput = { itemId: item.id, projectId, expectedRevision: snapshot.revision, expectedVisit: snapshot.visit,
      request: { mode: "force-rules" } };
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: offlineIntake, routing: { rules: [
      { id: "support-chores", when: { kinds: ["chore"] }, goesTo: { workstream: "support", block: "tri" } },
      { id: "support-bugs", when: { kinds: ["bug"] }, goesTo: { workstream: "support", block: null } },
    ] } }));
    expect(await wire("routeCard", ownerInput)).toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
    expect(await wire("intake", { args: ["route", item.id, "--auto", ...scope] })).toMatchObject({ isError: true, text: expect.stringContaining("verified owner") });
    expect(await panel("routeItem", ownerInput, trusted)).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect(await wire("intake", { args: ["sweep", ...scope] })).toMatchObject({ isError: false });
    expect(await items.routeSnapshot(item.id)).toEqual(snapshot);
    const latestRoute = async () => {
      const read = await wire("approvals", { args: scope });
      expect(read.isError, read.text).toBe(false);
      return (read.data as ApprovalsView).cards.find((card) => card.item?.id === item.id)!;
    };
    const card = await latestRoute();
    expect(card.kind).toBe("route");
    const request = () => wire("owner-action-request", { verb: "intake-route", args: ["route", item.id, "--auto", ...scope] });
    expect(await request()).toMatchObject({ isError: false });
    const [old] = await pending();
    expect(old.detail).toContain(card.revision);
    const flow = snapshot.item.flow!;
    await items.setFlowState(item.id, { ...flow, awaiting: { ...flow.awaiting!, reason: "Replacement owner wait" } }, "needs", card.since);
    const replacement = (await items.routeSnapshot(item.id))!;
    const refreshed = await latestRoute();
    expect(refreshed).toMatchObject({ id: card.id, since: card.since });
    expect(refreshed.revision).not.toBe(card.revision);
    expect(await redeem(old)).toMatchObject({ isError: true, data: { error: "stale" } });
    expect(await items.routeSnapshot(item.id)).toEqual(replacement);

    const opened = await request();
    expect(opened).toMatchObject({ isError: false });
    const [reviewed] = await pending();
    expect(JSON.stringify(opened)).not.toContain(`"code":"${reviewed.code}"`);
    expect(await wire("pendingGrants", {})).toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
    expect(reviewed.detail).toContain('"destination":{"block":"tri","workstream":"support"}');
    expect(await redeem(reviewed, { input: { revision: refreshed.revision, destination: { workstream: "support", block: "fix" } } }))
      .toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
    expect(await items.routeSnapshot(item.id)).toEqual(replacement);
    expect(await redeem(reviewed)).toMatchObject({ isError: false, text: "Item routed" });
    expect(await items.get(item.id)).toMatchObject({ status: "open", visits: [{ workstream: "support", stage: "tri" }] });
    expect(await pending()).toEqual([]);
    const bug = await admit("Automatically routed bug", "bug");
    const { events } = await new EventLog(namespace).list({ itemId: bug.id, scope: { projectId } });
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ action: "routed", actor: "conductor" })]));
    expect(bug.visits[0]).toMatchObject({ workstream: "support", stage: "in" });
  });

  it("keeps legacy confirmation available on the socket without a grant or an owner challenge", async () => {
    const confirmed = await wire("confirm", { args: [terminalId] });
    expect(confirmed.isError, confirmed.text).toBe(false);
    expect(confirmed.data).toMatchObject({ ok: true, notified: true });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ terminalId, text: expect.stringContaining("agent-team kickoff") }));
    const store = new Store(namespace);
    await store.load();
    expect(store.lead(terminalId)?.brief?.confirmedBy).toBe("panel");
    expect(await panel("approvalRecords", { projectId })).toEqual([]);
    expect(await pending()).toEqual([]);
  });
});
