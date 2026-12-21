import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { decisionLabels, type DecisionRecord } from "../src/shared/decision-log";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { jevDigestSection } from "../src/worker/decision-log";
import { createDigestReader, createDigester } from "../src/worker/digest";
import { EventLog } from "../src/worker/event-log";
import { createNotifier } from "../src/worker/notify";

const projectId = "a";
const now = new Date(2026, 11, 19, 18);
const until = now.toISOString();
const since = new Date(2026, 11, 18, 18).toISOString();
const priorMidnight = new Date(2026, 11, 19).toISOString();
const beforeMidnight = new Date(Date.parse(priorMidnight) - 1).toISOString();
const operationId = "owner-undo";
const window = { since, until };

function row(i: number, patch: Partial<DecisionRecord> = {}): DecisionRecord {
  return { id: `D${i}`, eventId: `E${i}`, projectId, itemId: "WI-0001", runId: null, taskId: null, check: null,
    resolutionGeneration: null, point: "exit", ...decisionLabels("exit", "pass"), question: "Can we proceed?", answer: "pass",
    score: 0.9, note: null, outcome: "decided", effect: { kind: "exit", before: { workstream: "dev", block: "check", stageRunId: "R001" },
      visitId: "visit", afterId: "next", startedRunId: null, revision: 1 }, revision: 1, commitSequence: i, at: beforeMidnight,
    latencyMs: 42, ...patch };
}

it("counts the F18 window (since exclusive, until inclusive) without counting advice, pending Undo or other projects", async () => {
  const rows = Array.from({ length: 11 }, (_, i) => row(i + 1));
  rows.push(row(12, { at: until }), row(13, { at: since }), row(14, { at: new Date(Date.parse(until) + 1).toISOString() }));
  rows[0] = row(1, { undo: { state: "done", operationId, undoneAt: priorMidnight } });
  rows[1] = row(2, { undo: { state: "doing", step: "admitted", operationId: "uncertain", visitAt: priorMidnight } });
  rows.push(row(15, { outcome: "advice", effect: { kind: "none" } }));
  const section = jevDigestSection({ read: async id => id === projectId ? rows : [] });
  expect(await section.build(window, projectId)).toEqual({ text: "Jev decided 12, you undid 1", counts: { decided: 12, undone: 1 } });
  expect(await section.build(window, "never-acted")).toBeNull();
  expect(await section.build({ since: beforeMidnight, until: new Date(Date.parse(beforeMidnight) + 1).toISOString() }, "never-acted")).toBeNull();
  expect(await section.build({ since, until: new Date(Date.parse(since) + 1).toISOString() }, projectId)).toBeNull();
});

it("counts Undo at durable reopen, not delayed audit after the local day boundary", async () => {
  const record = row(1, { at: new Date(Date.parse(beforeMidnight) - 60_000).toISOString(),
    undo: { state: "doing", step: "audit", operationId, visitAt: beforeMidnight, undoneAt: beforeMidnight } });
  const section = jevDigestSection({ read: async () => [record] });
  const prior = { since, until: beforeMidnight };
  const current = { since: beforeMidnight, until };
  expect(await section.build(prior, projectId)).toMatchObject({ counts: { decided: 1, undone: 1 } });
  expect(await section.build(current, projectId)).toBeNull();
  record.undo = { state: "done", operationId, undoneAt: beforeMidnight };
  expect(await section.build(prior, projectId)).toEqual({ text: "Jev decided 1, you undid 1", counts: { decided: 1, undone: 1 } });
  expect(await section.build(current, projectId)).toBeNull();
});

async function delivery(sections: readonly ReturnType<typeof jevDigestSection>[] = []) {
  const dir = await mkdtemp(join(tmpdir(), "jev-digest-"));
  const eventLog = new EventLog(dir);
  const notify = vi.fn(async (_title: string, _body: string) => ({ ok: true } as const));
  const notifier = createNotifier({ adapter: { notify }, eventLog, store: { get: async () => undefined },
    now: () => now, stateDir: dir, readSettings: async () => defaultFactorySettings(),
    quietNow: async () => ({ active: false, until: null }) });
  onTestFinished(async () => { notifier.stop(); await rm(dir, { force: true, recursive: true }); });
  const digest = createDigester({ stateDir: dir, notifier, eventLog, store: { all: async () => [] }, now: () => now,
    projects: async () => [{ projectId, name: "Project A", digest: { enabled: true, at: "18:00" } }], sections });
  async function build() {
    await digest.tick();
    return createDigestReader(dir).latest();
  }
  return { eventLog, notify, build };
}

it("delivers and saves a digest when it only has a Jev section without changing the M5 notification", async () => {
  const f = await delivery([jevDigestSection({ read: async () => [row(1)] })]);
  expect(await f.build()).toMatchObject({ counts: { shipped: 0, waiting: 0, escalated: 0 }, projects: [{
    projectId, sections: [expect.objectContaining({ id: "jev", lines: ["Jev decided 1, you undid 0"] })],
  }] });
  expect(f.notify).toHaveBeenCalledExactlyOnceWith("Conductor", "Daily digest: 0 shipped, 0 wait for you, 0 escalated. Open Activity.");
  expect((await f.eventLog.list({ scope: { projectId } })).events.map(e => e.action)).toEqual(["digest-built"]);
});

it("produces the same saved bytes and notification as M5 when Jev did not act", async () => {
  const baseline = await delivery();
  const idleJev = await delivery([jevDigestSection({ read: async () => [] })]);
  for (const f of [baseline, idleJev]) await f.eventLog.append({ kind: "conductor", action: "shipped", actor: "conductor",
    projectId, itemId: "WI-0001", text: "Shipped", data: { title: "First item" } }, beforeMidnight);
  const first = await baseline.build();
  expect(first).toMatchObject({ counts: { shipped: 1 } });
  expect(JSON.stringify(await idleJev.build())).toBe(JSON.stringify(first));
  expect(idleJev.notify.mock.calls).toEqual(baseline.notify.mock.calls);
});
