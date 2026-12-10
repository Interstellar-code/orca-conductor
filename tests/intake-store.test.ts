import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { intakeAddFieldsSchema, sourceKeyOf } from "../src/shared/intake";
import { IntakeStore, type IntakeClaim } from "../src/worker/intake-store";
import { acquireWorkLock } from "../src/worker/work-lock";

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
  it("atomically binds concurrent attempts, rejects replacement fields, and retains an outcome after cleanup", async () => {
    expect(await store.addOutcome(project.projectId, "attempt")).toEqual({ state: "not-seen" });
    const [one, two] = await Promise.all([
      store.bindRequest(project, "attempt", fields, null, at),
      new IntakeStore(dir).bindRequest(project, "attempt", fields, null, at),
    ]);
    expect(one.id).toBe(two.id);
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
    const restarted = new IntakeStore(dir);
    const results = await Promise.all([store.reserveCreate(project.projectId, request.id), restarted.reserveCreate(project.projectId, request.id)]);
    expect(results.map(({ granted }) => granted).sort()).toEqual([false, true]);
    expect(await restarted.addOutcome(project.projectId, "open")).toMatchObject({ state: "incomplete", requestId: request.id });
    expect(await restarted.findRequestByMarker(project.projectId, repository, request.openIssue!.marker)).toMatchObject({ id: request.id, goesTo: fields.goesTo });
    expect(await restarted.findRequestByMarker(other.projectId, repository, request.openIssue!.marker)).toBeNull();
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
