import type { Run } from "./collab";
import { FactorySettingsSchema, type FactorySettings } from "./factory-settings";

type StallWatch = FactorySettings["stallWatch"];

const SPINNER_ROW = /^[\u2800-\u28ff·✢✳✶✻✽⟳]/u;
const RUNNING_TIME = /\b\d+(?:(?:\.\d+)?s|m(?: ?\d+(?:\.\d+)?s)?|:\d{2})\b/;
// Match captured CLI chrome, not ordinary Codex bullet output.
const STATUS_ROW = /^(?:• Working \([^)]* • esc to interrupt\)|└ Tip: |⚡ .* │ 📅 wk )/u;

export function stableRows(lines: readonly string[]): string[] {
  const rows: string[] = [];
  for (const line of lines) {
    const row = line.trim();
    if (row && !SPINNER_ROW.test(row) && !STATUS_ROW.test(row) && !RUNNING_TIME.test(row)) rows.push(row);
  }
  return rows;
}

export function resolveStallWatch(settings?: StallWatch): StallWatch {
  return settings ?? FactorySettingsSchema.shape.stallWatch.parse(undefined);
}

export function progressSignature(run: Run): string {
  return JSON.stringify([
    run.id, run.posts.at(-1)?.seq,
    run.claims.map(({ path, agentId }) => [path, agentId]),
    run.tasks.map(({ id, state, owner, result }) => [id, state, owner, result]),
    run.members.map(({ agentId, state, result }) => [agentId, state, result]),
  ]);
}

export interface StallState {
  signature: string;
  progressAt: number;
  lastTickAt: number;
  episodeId: string;
  nudges: number;
  watched: boolean;
}

type StallAction = { kind: "nudge"; nudge: number } | { kind: "escalate" };

/** Returns a due action. The caller increments nudges only after confirmed delivery. */
export function stallStep(previous: StallState | null, input: {
  signature: string;
  now: number;
  watched: boolean;
  settings: StallWatch;
  episodeId: () => string;
}): { state: StallState; action: StallAction | null } {
  const { signature, now, settings, episodeId } = input;
  const watched = input.watched && settings.enabled;
  if (!previous || previous.signature !== signature) {
    return { state: { signature, progressAt: now, lastTickAt: now, episodeId: episodeId(), nudges: 0, watched }, action: null };
  }
  const gap = now - previous.lastTickAt;
  const excluded = !watched || !previous.watched || gap > 120_000;
  const state = { ...previous, watched, lastTickAt: now, progressAt: previous.progressAt + (excluded ? gap : 0) };
  if (excluded) return { state, action: null };
  const windows = Math.floor((now - state.progressAt) / (settings.silentMinutes * 60_000));
  if (windows > settings.maxNudges) return { state, action: { kind: "escalate" } };
  if (state.nudges < windows) return { state, action: { kind: "nudge", nudge: state.nudges + 1 } };
  return { state, action: null };
}
