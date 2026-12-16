import { describe, expect, it } from "vitest";
import { addPost, addTasks, createRun, upsertMember, type Run } from "../src/shared/collab";
import { progressSignature, resolveStallWatch, stableRows, stallStep, type StallState } from "../src/shared/stall";

it("keeps OMP output but ignores timing rows captured by orca terminal read --screen", () => {
  const output = "  ✓ write: Writing tests";
  const first = [output, " 2026-12-16 23:10:17  Δ 2m4s  ⤵ 122  ⤴ 150  💾 91K  ⏱ 1.3s  ⚡ 40.7/s"];
  const second = [output, " 2026-12-16 23:10:21  Δ 2m8s  ⤵ 360  ⤴ 131  💾 91K  ⏱ 1.3s  ⚡ 33.8/s"];
  expect(stableRows(first)).toEqual([output.trim()]);
  expect(stableRows(second)).toEqual(stableRows(first));
  expect(stableRows([...second, "Tests passed"])).toEqual([output.trim(), "Tests passed"]);
});

const minute = 60_000;
const at = "2026-11-12T00:00:00.000Z";

function run(): Run {
  const created = createRun({ id: "run-1", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "test", planApproval: false, now: at });
  const staffed = upsertMember(created, { role: "api", agentId: "a", title: "api", task: "" }, at);
  return addTasks(staffed, [{ title: "Implement", role: "api" }], "lead", at).run;
}

describe("stall progress signature", () => {
  it("changes for a new run, board post, claim, task and member progress", () => {
    const base = run();
    const signature = progressSignature(base);
    const posted = addPost(base, { author: "api", agentId: "a", kind: "update", text: "Progress", to: [], files: [] }, at).run;
    const variants: Run[] = [
      { ...base, id: "run-2" },
      posted,
      { ...base, claims: [{ role: "api", agentId: "a", path: "src/api.ts", at }] },
      { ...base, tasks: [{ ...base.tasks[0], state: "doing" }] },
      { ...base, tasks: [{ ...base.tasks[0], owner: "a" }] },
      { ...base, tasks: [{ ...base.tasks[0], result: "done" }] },
      { ...base, members: [{ ...base.members[0], state: "done" }] },
      { ...base, members: [{ ...base.members[0], result: "finished" }] },
    ];
    for (const changed of variants) expect(progressSignature(changed)).not.toBe(signature);
  });

  it("ignores timestamps, wake-up bookkeeping and a member merely working", () => {
    const base = run();
    const changed: Run = {
      ...base,
      updatedAt: "2026-11-12T01:00:00.000Z",
      tasks: base.tasks.map((task) => ({ ...task, updatedAt: "2026-11-12T01:00:00.000Z" })),
      members: base.members.map((member) => ({ ...member, state: "working", nudges: member.nudges + 1, dispatchedAt: "2026-11-12T01:00:00.000Z" })),
    };
    expect(progressSignature(changed)).toBe(progressSignature(base));
  });
});

describe("stall watch schedule", () => {
  const defaults = resolveStallWatch();
  const configured = resolveStallWatch({ enabled: true, silentMinutes: 5, maxNudges: 1 });
  let episode = 0;
  const episodeId = () => `episode-${++episode}`;
  function tick(state: StallState | null, now: number, options: { signature?: string; watched?: boolean; settings?: typeof defaults } = {}) {
    return stallStep(state, { signature: options.signature ?? "same", now, watched: options.watched ?? true, settings: options.settings ?? defaults, episodeId });
  }
  function advance(state: StallState, from: number, to: number, options: { signature?: string; watched?: boolean; settings?: typeof defaults } = {}) {
    let result = tick(state, from, options);
    for (let now = from + minute; now <= to; now += minute) result = tick(result.state, now, options);
    return result;
  }

  it("resolves defaults and preserves configured settings", () => {
    expect(defaults).toEqual({ enabled: true, silentMinutes: 15, maxNudges: 2 });
    expect(configured).toEqual({ enabled: true, silentMinutes: 5, maxNudges: 1 });
  });

  it("nudges at 15 and 30 minutes and escalates at 45 minutes", () => {
    const initial = tick(null, 0);
    expect(initial.action).toBeNull();
    expect(advance(initial.state, minute, 14 * minute).action).toBeNull();
    const first = advance(initial.state, minute, 15 * minute);
    expect(first.action).toEqual({ kind: "nudge", nudge: 1 });
    const delivered = { ...first.state, nudges: 1 };
    expect(advance(delivered, 16 * minute, 29 * minute).action).toBeNull();
    const second = advance(delivered, 16 * minute, 30 * minute);
    expect(second.action).toEqual({ kind: "nudge", nudge: 2 });
    const twice = { ...second.state, nudges: 2 };
    expect(advance(twice, 31 * minute, 44 * minute).action).toBeNull();
    expect(advance(twice, 31 * minute, 45 * minute).action).toEqual({ kind: "escalate" });
  });

  it("uses the configured window and nudge limit", () => {
    const initial = tick(null, 0, { settings: configured });
    expect(advance(initial.state, minute, 4 * minute, { settings: configured }).action).toBeNull();
    const first = advance(initial.state, minute, 5 * minute, { settings: configured });
    expect(first.action).toEqual({ kind: "nudge", nudge: 1 });
    const delivered = { ...first.state, nudges: 1 };
    expect(advance(delivered, 6 * minute, 9 * minute, { settings: configured }).action).toBeNull();
    expect(advance(delivered, 6 * minute, 10 * minute, { settings: configured }).action).toEqual({ kind: "escalate" });
  });

  it("retries an undelivered nudge and escalates on time even if none were delivered", () => {
    const initial = tick(null, 0, { settings: configured });
    const due = advance(initial.state, minute, 5 * minute, { settings: configured });
    expect(due.action).toEqual({ kind: "nudge", nudge: 1 });
    expect(due.state.nudges).toBe(0);
    const retry = tick(due.state, 6 * minute, { settings: configured });
    expect(retry.action).toEqual({ kind: "nudge", nudge: 1 });
    expect(advance(retry.state, 7 * minute, 10 * minute, { settings: configured }).action).toEqual({ kind: "escalate" });
  });

  it("starts a new episode and resets delivered nudges when progress changes", () => {
    const initial = tick(null, 0, { settings: configured });
    const first = advance(initial.state, minute, 5 * minute, { settings: configured });
    const progress = tick({ ...first.state, nudges: 1 }, 6 * minute, { signature: "changed", settings: configured });
    expect(progress.action).toBeNull();
    expect(progress.state.nudges).toBe(0);
    expect(progress.state.episodeId).not.toBe(first.state.episodeId);
    expect(advance(progress.state, 7 * minute, 10 * minute, { signature: "changed", settings: configured }).action).toBeNull();
    expect(advance(progress.state, 7 * minute, 11 * minute, { signature: "changed", settings: configured }).action).toEqual({ kind: "nudge", nudge: 1 });
  });

  it("excludes skipped time without resetting the episode or delivered nudges", () => {
    const initial = tick(null, 0, { settings: configured });
    const first = advance(initial.state, minute, 5 * minute, { settings: configured });
    const skipped = advance({ ...first.state, nudges: 1 }, 6 * minute, 15 * minute, { watched: false, settings: configured });
    expect(skipped.action).toBeNull();
    expect(skipped.state.episodeId).toBe(first.state.episodeId);
    expect(skipped.state.nudges).toBe(1);
    const resumed = tick(skipped.state, 16 * minute, { settings: configured });
    expect(resumed.action).toBeNull();
    expect(advance(resumed.state, 17 * minute, 20 * minute, { settings: configured }).action).toBeNull();
    expect(tick(advance(resumed.state, 17 * minute, 20 * minute, { settings: configured }).state, 21 * minute, { settings: configured }).action).toEqual({ kind: "escalate" });
  });

  it("excludes a restart gap over two minutes but counts an ordinary two-minute tick", () => {
    const initial = tick(null, 0, { settings: configured });
    const two = tick(initial.state, 2 * minute, { settings: configured });
    const afterGap = tick(two.state, 12 * minute, { settings: configured });
    expect(afterGap.action).toBeNull();
    expect(afterGap.state.episodeId).toBe(initial.state.episodeId);
    expect(advance(afterGap.state, 13 * minute, 14 * minute, { settings: configured }).action).toBeNull();
    expect(advance(afterGap.state, 13 * minute, 15 * minute, { settings: configured }).action).toEqual({ kind: "nudge", nudge: 1 });
  });
});
