import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ownerTerminalAllowed } from "../src/cli/orca-conductor";
import type { ShimRequest, ShimResponse } from "../src/shared/ipc";
import type { GrantRequestView } from "../src/shared/views";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, type OwnerApi } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleClient, handleOwnerAction, type ClientDeps } from "../src/worker/client";
import type { UndoInput, UndoResult } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const undoName: keyof OwnerApi = "undoJevDecision";
const input: UndoInput = { decisionId: "D1", expectedRevision: 7, operationId: "undo-1" };
const projectId = "repo";
const at = "2026-12-19T12:00:00.000Z";
const verified = { panel: { id: "sidebar-1", surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID },
  signal: new AbortController().signal };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "jb-"));
  const state = join(root, "ns");
  const store = new Store(state);
  const events = new EventLog(state, { stateRoot: root });
  const approvals = new ApprovalService(state, { stateRoot: root, clock: () => at, openVisit: async () => at,
    writer: { recordOnce: (key, event, time) => events.appendOnce(key, event, time) } });
  const api = createApi({ adapter: {} as OrcaAdapter, store, workItems: new WorkItems(state), eventLog: events,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
  const canonical = { projectId, revision: input.expectedRevision, pointLabel: "Stage exit" };
  const undo = vi.fn<(request: UndoInput, project: string) => Promise<UndoResult>>(async (request, project) =>
    project === projectId && request.expectedRevision === canonical.revision
      ? { kind: "ok", message: "Decision undone." } : { kind: "stale", message: "The decision changed. Refresh and try again." });
  const log = vi.fn();
  const registry = createOwnerRegistry({ store, approvals, log, ownerUser: () => "owner", changed: () => {}, notify: async () => true,
    workspace: async () => ({ ok: true, projectId, root }), resolveTeam: async () => null,
    decisionLog: { undo, target: async id => id === input.decisionId ? { ...canonical } : null } });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } });
  onTestFinished(async () => { registry.dispose(); vi.useRealTimers(); await rm(root, { force: true, recursive: true }); });
  const panel = async (name: string, value: unknown, context: unknown = verified) => handlers.get(`api.${name}`)!(value, context);
  const pending = async () => await panel("pendingGrants", {}) as GrantRequestView[];
  const client: ClientDeps = { api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] };
  const request = (command: string, value: unknown): ShimRequest => ({ command, client: true, terminalId: null,
    workspaceId: null, userDataPath: null, cwd: root, input: value });
  const dispatch = (req: ShimRequest) => handleOwnerAction(req, registry, api) ?? handleClient(req, client);
  const wire = (command: string, value: unknown) => dispatch(request(command, value));
  return { root, events, api, panel, pending, wire, request, dispatch, canonical, undo, log };
}

it("runs Undo through a verified sidebar handler only, with no owner key on createApi", async () => {
  const f = await fixture();
  expect(Object.keys(f.api)).toContain("decisions");
  expect(Object.keys(f.api)).not.toContain(undoName);
  for (const context of [{}, { ...verified, panel: { ...verified.panel, id: "" } },
    { ...verified, signal: AbortSignal.abort() }, { panel: { ...verified.panel, surface: "board" } }]) {
    expect(await f.panel(undoName, input, context)).toMatchObject({ ok: false });
  }
  expect(await f.panel(undoName, { ...input, projectId: "another-project" })).toMatchObject({ ok: false });
  expect(f.undo).not.toHaveBeenCalled();
  expect(await f.panel(undoName, input)).toMatchObject({ kind: "ok" });
  expect(f.undo).toHaveBeenCalledExactlyOnceWith(input, projectId);
});

it("refuses raw direct Undo on the socket and audits the refusal without invoking the effect", async () => {
  const f = await fixture();
  const server = createServer(socket => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk;
      if (!buffer.endsWith("\n")) return;
      void f.dispatch(JSON.parse(buffer) as ShimRequest).then(answer => socket.end(`${JSON.stringify(answer)}\n`), error => socket.destroy(error));
    });
  });
  const path = join(f.root, "owner.sock");
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const raw = { ...f.request(undoName, { ...input, principal: { type: "owner", via: "panel" } }), terminalId: "agent" };
  const reply = await new Promise<ShimResponse>((resolve, reject) => {
    const socket = createConnection(path, () => socket.write(`${JSON.stringify(raw)}\n`));
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", chunk => { buffer += chunk; });
    socket.on("end", () => resolve(JSON.parse(buffer) as ShimResponse));
    socket.on("error", reject);
  });
  expect(reply).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
  expect(f.undo).not.toHaveBeenCalled();
  expect((await f.events.list({ limit: 50 })).events.map(row => row.action)).toContain("approval-refused");
});

it("redeems an admitted pending Undo as a neutral result, not a refusal", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(at));
  const result = { kind: "pending-not-reopened", message: "Undo pending: waiting for the run to stop." } as const;
  f.undo.mockResolvedValueOnce(result);
  expect(await f.wire("owner-action-request", { action: undoName, input })).toMatchObject({ isError: false });
  const [challenge] = await f.pending();
  const reply = await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code });
  expect(reply).toMatchObject({ isError: false, text: result.message, data: { ...result, pending: true } });
  expect(reply.data).not.toHaveProperty("ok");
  expect(reply.data).not.toHaveProperty("code");
  expect(f.undo).toHaveBeenCalledExactlyOnceWith(input, projectId);
});

it("keeps a busy Undo distinct from a stale grant", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(at));
  const result = { kind: "busy", message: "The decision is busy. Try again." } as const;
  f.undo.mockResolvedValueOnce(result);
  expect(await f.wire("owner-action-request", { action: undoName, input })).toMatchObject({ isError: false });
  const [challenge] = await f.pending();
  expect(await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code }))
    .toMatchObject({ isError: true, data: { ok: false, code: "APPROVAL_LOCK_BUSY", ...result } });
});

it("never redirects an issued Undo code when canonical project lookup changes", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(at));
  expect(await f.wire("owner-action-request", { action: undoName, input })).toMatchObject({ isError: false });
  const [challenge] = await f.pending();
  f.canonical.projectId = "other-project";
  f.undo.mockResolvedValueOnce({ kind: "unreadable", message: "Decision log is unreadable." });
  expect(await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code }))
    .toMatchObject({ isError: true });
  expect(f.undo).not.toHaveBeenCalledWith(expect.anything(), "other-project");
});

it("freezes the expected revision and identifiers, rejects wrong and expired codes and never exposes a code in the audit", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(at));
  expect(ownerTerminalAllowed(false, {})).toBe(false);
  expect(ownerTerminalAllowed(true, { ORCA_TERMINAL_HANDLE: "agent" })).toBe(false);
  const request = { action: undoName, input };
  const opened = await f.wire("owner-action-request", request);
  expect(opened).toMatchObject({ isError: false, data: { action: undoName } });
  expect(opened.data).not.toHaveProperty("code");
  const [challenge] = await f.pending();
  expect(challenge).toMatchObject({ action: undoName, target: input.decisionId, code: expect.stringMatching(/^\d{6}$/),
    detail: `Project ${projectId}\nUndo Stage exit · revision ${input.expectedRevision}` });
  expect(await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code === "000000" ? "000001" : "000000" }))
    .toMatchObject({ isError: true, data: { code: "GRANT_CODE_INVALID" } });
  expect(await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code, input: { ...input, expectedRevision: 8 } }))
    .toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
  expect(f.undo).not.toHaveBeenCalled();

  f.canonical.revision++;
  const stale = await f.wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code });
  expect(stale).toMatchObject({ isError: true, data: { kind: "stale" } });
  expect(f.undo).toHaveBeenCalledExactlyOnceWith(input, projectId);

  expect(await f.wire("owner-action-request", { action: undoName,
    input: { ...input, expectedRevision: f.canonical.revision, operationId: "expires" } })).toMatchObject({ isError: false });
  const [expiry] = await f.pending();
  vi.setSystemTime(new Date(Date.parse(expiry.expiresAt) + 1));
  expect(await f.wire("owner-action-redeem", { requestId: expiry.requestId, code: expiry.code }))
    .toMatchObject({ isError: true, data: { code: "GRANT_REQUEST_EXPIRED" } });
  expect(f.undo).toHaveBeenCalledTimes(1);
  const diagnostics = JSON.stringify({ events: (await f.events.list({ limit: 50 })).events, logger: f.log.mock.calls });
  expect(diagnostics).not.toMatch(/"code":"\d{6}"/);
  for (const code of [challenge.code, expiry.code]) expect(diagnostics).not.toContain(JSON.stringify(code));
});
