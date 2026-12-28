import { expect, it } from "vitest";
import { BUSY_SWEEP_META, QUIET_SWEEP_META } from "../src/shared/intake";
import type { FactoryEvent } from "../src/shared/work-items";
import { withSavedSweeps } from "../src/worker/latest-sweeps";

const T1 = "2026-12-24T03:33:53.000Z";
const T2 = "2026-12-24T06:00:10.000Z";
const NOW = "2026-12-24T06:01:00.000Z";
const failed = (reason: string): FactoryEvent => ({ id: "2026-12-000001", at: T1, kind: "automation", action: "sweep-ran", text: "Intake sweep ran",
  meta: "The Conductor state lock /state/work.lock is held by another worker (pid 42).", itemId: null, runId: null, projectId: "p", actor: "automation",
  data: { result: "error", reason, claimed: 0, automation: "Intake sweep" } });

it("replaces an old failure with a newer saved sweep that wrote no event", () => {
  expect(withSavedSweeps([failed("network")], { p: { at: T2, result: "ran", reason: null } }, NOW)).toEqual([
    expect.objectContaining({ at: T2, projectId: "p", meta: QUIET_SWEEP_META, data: expect.objectContaining({ result: "ran", reason: null }) }),
  ]);
});

it("keeps a failure that is newer than the saved sweep, and ignores a saved time after the requested one", () => {
  const event = failed("network");
  expect(withSavedSweeps([event], { p: { at: "2026-12-22T20:57:09.000Z", result: "ran", reason: null } }, NOW)).toEqual([event]);
  expect(withSavedSweeps([event], { p: { at: "2026-12-24T07:00:00.000Z", result: "ran", reason: null } }, NOW)).toEqual([event]);
});

it("shows a busy lock as a wait without the lock path", () => {
  const [event] = withSavedSweeps([failed("state-lock-busy")], {}, NOW);
  expect(event).toMatchObject({ at: T1, meta: BUSY_SWEEP_META, data: { result: "skipped", reason: null } });
});

it("leaves other automations and projects alone", () => {
  const stall: FactoryEvent = { ...failed("x"), action: "stall-nudged", data: null };
  const github: FactoryEvent = { ...failed("x"), data: { automation: "GitHub label trigger" } };
  expect(withSavedSweeps([stall, github], { q: { at: T2, result: "error", reason: "network" } }, NOW)).toEqual([
    stall, github, expect.objectContaining({ projectId: "q", data: expect.objectContaining({ result: "error", reason: "network" }) }),
  ]);
});
