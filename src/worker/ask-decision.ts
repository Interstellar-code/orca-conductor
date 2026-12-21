import { decide, needsJev, type Decision, type DecisionInput } from "../shared/decide";
import { buildQuestion, type QuestionFacts } from "../shared/decide-question";
import type { AppliedReceipt, DecisionRecord } from "../shared/decision-log";
import { defaultFactorySettings, type FactorySettings } from "../shared/factory-settings";
import { createHash } from "node:crypto";
import type { DecisionModel, JevResult, PointMode, resolvePoint } from "../shared/jev";

export interface DecisionRequest {
  point: string;
  projectId: string;
  repoRoot: string;
  itemId?: string;
  runId?: string;
  key: string;
  rule: DecisionInput["rule"];
  facts: Omit<QuestionFacts, "projectId" | "repoRoot">;
  adviceOnly?: boolean;
}

export interface AskedDecision extends Decision {
  decisionId: string;
  asked: boolean;
  reused: boolean;
  mode: PointMode;
  threshold: number;
  question: string;
  latencyMs: number | null;
}

interface Dependencies {
  model: Pick<DecisionModel, "ask">;
  resolvePoint: typeof resolvePoint;
  settings(projectId: string): Promise<FactorySettings | undefined> | FactorySettings | undefined;
  status(projectId: string): Promise<{ mode: string }>;
  now(): number;
  byDecisionId(projectId: string, decisionId: string): Promise<AppliedReceipt | DecisionRecord | null>;
  log(message: string): void;
}

export type AskDecision = (request: DecisionRequest) => Promise<AskedDecision>;

export function createAskDecision(deps: Dependencies): AskDecision {
  const flights = new Map<string, Promise<AskedDecision>>();
  // Bridge model completion to the caller's durable receipt. Keep no input text or raw provider payload.
  const provisional = new Map<string, { fingerprint: string; decision: AskedDecision }>();
  const queue: (() => void)[] = [];
  let active = 0;

  async function resolve(request: DecisionRequest, decisionId: string, key: string): Promise<AskedDecision> {
    const { point, projectId, repoRoot, rule } = request;
    let settings: FactorySettings | undefined;
    try {
      settings = await deps.settings(projectId);
    } catch {
      deps.log("Project decision settings unavailable. Using local rules.");
    }
    const config = deps.resolvePoint(point, settings ?? defaultFactorySettings());
    const { threshold, fallback } = config;
    const mode = request.adviceOnly && config.mode !== "off" ? "advise" : config.mode;
    const base = { decisionId, threshold, asked: false, reused: false, question: "", latencyMs: null };
    if (!settings || !needsJev(point, mode, rule) || (await deps.status(projectId)).mode !== "on") {
      provisional.delete(key);
      return { ...base, mode: "off", ...decide({ point, rule, mode: "off", threshold, fallback, choices: [], jev: "not-asked" }) };
    }
    const saved = await deps.byDecisionId(projectId, decisionId);
    if (saved) {
      provisional.delete(key);
      const applied = saved.outcome === "decided";
      return {
        ...base, reused: true, mode: saved.mode ?? mode, threshold: saved.threshold ?? threshold,
        question: saved.question, latencyMs: saved.latencyMs, score: saved.score, note: saved.note,
        fallback: saved.fallback === undefined ? fallback : saved.fallback,
        outcome: applied ? "jev-decided" : saved.outcome === "advice" ? "advised"
          : saved.outcome === "sent-to-you" ? "below-threshold" : "unavailable",
        by: applied ? "jev" : "fallback", answer: applied ? saved.answer : null, advice: applied ? null : saved.answer,
        reason: saved.reason,
      };
    }
    const question = buildQuestion(point, { ...request.facts, projectId, repoRoot });
    const input = { point, rule, mode, threshold, fallback, choices: question?.choices ?? [] };
    if (!question) return { ...base, mode, ...decide({ ...input, jev: "not-asked" }) };
    const fingerprint = createHash("sha256").update(JSON.stringify([question, request.itemId, request.runId, settings.jev, mode, threshold, fallback])).digest("hex");
    const prior = provisional.get(key);
    if (prior?.fingerprint === fingerprint) return prior.decision;
    const start = deps.now();
    let jev: JevResult;
    try {
      jev = await deps.model.ask(question);
    } catch {
      deps.log("Jev model call failed.");
      jev = { kind: "none", reason: "unreachable" };
    }
    const decision = { ...base, mode, asked: true, question: question.text, latencyMs: Math.max(0, deps.now() - start), ...decide({ ...input, jev }) };
    // Bound discarded/stale calls, which can never be acknowledged by a subject commit.
    if (provisional.size >= 256) provisional.delete(provisional.keys().next().value!);
    provisional.set(key, { fingerprint, decision });
    return decision;
  }

  return request => {
    const decisionId = `${request.point}:${request.key}`;
    const key = JSON.stringify([request.projectId, decisionId]);
    const pending = flights.get(key);
    if (pending) return pending;
    // Transfer the slot directly to the oldest waiter. Read settings only after admission.
    const admitted = active < 3 ? (active++, Promise.resolve()) : new Promise<void>(ready => queue.push(ready));
    const flight = admitted.then(() => resolve(request, decisionId, key)).finally(() => {
      flights.delete(key);
      const next = queue.shift();
      if (next) next();
      else active--;
    });
    flights.set(key, flight);
    return flight;
  };
}
