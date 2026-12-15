import { expect, it, vi } from "vitest";
import { MAX_FLOW_BYTES, parseFlow } from "../src/shared/workstream-flow";
import type { WorkstreamDraft, WorkstreamDraftRequest } from "../src/shared/workstream-draft";
import type { OrcaAdapter, OrcaWorker } from "../src/worker/adapter";
import { registerWorkstreamDrafts } from "../src/worker/workstream-draft";

const draft: WorkstreamDraft = {
  sessionId: "00000000-0000-4000-8000-000000000001", baseDigest: "a".repeat(64), id: "support", originalName: "Support",
  flow: { version: 1, name: "", color: "#123456", blocks: [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "" },
    { id: "done", kind: "end", title: "", x: 100, y: 0, sub: "" },
  ], links: [] },
};
const board = { id: "editor-1", surface: "editor", contributionId: "factory-board" };
const dash = { id: "dashboard-1", surface: "panel", contributionId: "dashboard" };
type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];

function setup() {
  let root = "/checkout";
  const storage = new Map<string, unknown>();
  const persist = async (key: string, value: unknown) => { storage.set(key, structuredClone(value)); };
  const set = vi.fn(persist);
  const get = vi.fn(async (key: string) => structuredClone(storage.get(key)));
  function boot() {
    let handle: Handler;
    const registration = registerWorkstreamDrafts({ orca: {
      host: { call: async () => ({ projects: [
        { id: "p", path: root, hostId: "local" }, { id: "q", path: "/other", hostId: "local" }, { id: "remote", path: root, hostId: "remote" },
      ] }) },
      panels: { handle(_name: string, handler: Handler) { handle = handler; return { dispose() {} }; } },
      storage: { get, set },
    } } as unknown as OrcaAdapter, (panel) => (panel as typeof board | undefined)?.contributionId === "factory-board");
    return Object.assign(
      async (request: WorkstreamDraftRequest, panel = board) => handle(request, { panel: panel as unknown as string }),
      { assertProposalOwner: registration.assertProposalOwner },
    );
  }
  return { boot, get, set, persist, moveRoot(path: string) { root = path; } };
}
const store = { action: "store", projectId: "p", draft } as const;
const read = { action: "read", projectId: "p" } as const;
const discard = { action: "discard", projectId: "p", sessionId: draft.sessionId } as const;

it("recovers exact unfinished content after a frame and worker restart without making it a valid flow", async () => {
  const fixture = setup();
  await fixture.boot()(store);
  const reopened = fixture.boot();
  await expect(reopened(read, { ...board, id: "editor-2" })).resolves.toEqual(draft);
  expect(parseFlow(JSON.stringify(draft.flow))).toMatchObject({ ok: false, code: "invalid_flow" });
  await expect(reopened({ ...read, projectId: "q" })).resolves.toBeNull();
  fixture.moveRoot("/moved");
  await expect(reopened(read)).resolves.toBeNull();
  fixture.moveRoot("/checkout");
  await expect(reopened(read)).resolves.toEqual(draft);
});

it("does not replace or discard a different session and denies non-Board or remote requests", async () => {
  const fixture = setup();
  const request = fixture.boot();
  await expect(request(store, dash)).rejects.toThrow(/open the Workstreams editor/i);
  await expect(request({ ...store, projectId: "remote" })).rejects.toThrow(/local Orca project/i);
  expect(fixture.set).not.toHaveBeenCalled();
  await request(store);
  const other = "00000000-0000-4000-8000-000000000002";
  await expect(request({ ...store, draft: { ...draft, sessionId: other } })).rejects.toThrow(/another draft/i);
  await request({ ...discard, sessionId: other });
  await expect(request(read)).resolves.toEqual(draft);
  await request(discard);
  await expect(fixture.boot()(read)).resolves.toBeNull();
});

it("only lets the recovering frame update or discard when two Board frames share a draft session", async () => {
  const fixture = setup();
  const request = fixture.boot();
  const otherFrame = { ...board, id: "editor-2" };
  const newer = { ...draft, flow: { ...draft.flow, name: "Newer edits" } };
  await request(store, board);
  // Start recovery and the newer checkpoint before the old frame's two delayed mutations.
  const recovered = request(read, otherFrame);
  const updated = request({ ...store, draft: newer }, otherFrame);
  const lateStore = expect(request(store, board)).rejects.toThrow(/another Board tab/i);
  const lateDiscard = expect(request(discard, board)).resolves.toBeNull();
  await expect(recovered).resolves.toEqual(draft);
  await Promise.all([updated, lateStore, lateDiscard]);
  await expect(fixture.boot()(read, otherFrame)).resolves.toEqual(newer);
  // An old frame can explicitly recover again, but gets the newer content before taking ownership.
  await expect(request(read, board)).resolves.toEqual(newer);
  fixture.set.mockClear();
  await expect(request(discard, otherFrame)).resolves.toBeNull();
  expect(fixture.set).not.toHaveBeenCalled();
  await expect(request(read, board)).resolves.toEqual(newer);
  await request(discard, board);
  await expect(request({ ...store, draft: newer }, otherFrame)).rejects.toThrow(/another Board tab/i);
  await expect(request(store, board)).rejects.toThrow(/was discarded/i);
  await expect(request(read, board)).resolves.toBeNull();
});

it("warns without changing a damaged backup and allows proposals, replacement and discard", async () => {
  const fixture = setup();
  const request = fixture.boot();
  await request(store);
  const key = fixture.set.mock.lastCall![0];
  const damaged = { frame: "other-frame", draft: { ...draft, baseDigest: "invalid" } };
  await fixture.persist(key, damaged);
  await expect(request(read)).rejects.toThrow("The draft backup could not be recovered.");
  expect(await fixture.get(key)).toEqual(damaged);
  await expect(request.assertProposalOwner("p", "/checkout", board)).resolves.toBeUndefined();
  expect(await fixture.get(key)).toEqual(damaged);

  await request(store);
  await expect(request(read)).resolves.toEqual(draft);
  await fixture.persist(key, damaged);
  await request(discard);
  await expect(request(read)).resolves.toBeNull();
});

it("does not mistake storage read failures for an ownerless backup", async () => {
  const fixture = setup();
  const request = fixture.boot();
  fixture.get.mockRejectedValue(new Error("Draft storage unavailable"));
  await expect(request(read)).rejects.toThrow("Draft storage unavailable");
  await expect(request(store)).rejects.toThrow("Draft storage unavailable");
  await expect(request(discard)).rejects.toThrow("Draft storage unavailable");
  await expect(request.assertProposalOwner("p", "/checkout", board)).rejects.toThrow("Draft storage unavailable");
  expect(fixture.set).not.toHaveBeenCalled();
});

it("rejects an owner's discard when storage cannot clear it and preserves the checkpoint", async () => {
  const fixture = setup();
  const request = fixture.boot();
  await request(store);
  fixture.set.mockRejectedValueOnce(new Error("Draft storage unavailable"));
  await expect(request(discard)).rejects.toThrow("Draft storage unavailable");
  await expect(request(read)).resolves.toEqual(draft);
  await expect(request(discard)).resolves.toBeNull();
  await expect(request(read)).resolves.toBeNull();
});

it("oversize edits preserve the last backup and a queued discard wins over a slow checkpoint", async () => {
  const fixture = setup();
  const request = fixture.boot();
  await request(store);
  await expect(request({ ...store, draft: { ...draft, flow: { ...draft.flow, blocks: [{
    id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "a".repeat(MAX_FLOW_BYTES),
  }] } } })).rejects.toThrow(/too large/i);
  await expect(request(read)).resolves.toEqual(draft);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  fixture.set.mockImplementationOnce(async (key, value) => { await held; await fixture.persist(key, value); });
  const edits = request({ ...store, draft: { ...draft, flow: { ...draft.flow, name: "Later" } } });
  const cleared = request(discard);
  await new Promise<void>(resolve => setImmediate(resolve));
  release();
  await Promise.all([edits, cleared]);
  await expect(request(read)).resolves.toBeNull();
});
