import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addTasks, createRun } from "../src/shared/collab";
import { decisionLabels, type AppliedReceipt } from "../src/shared/decision-log";
import { createDecisionLog } from "../src/worker/decision-log";
import { jevNow } from "./board-jev-fixtures";

// Run in Node only. The harness gets the projection, never the log or its dependencies.
async function project() {
  const stateRoot = await mkdtemp(join(tmpdir(), "jev-card-"));
  try {
    const at = new Date(jevNow - 60000).toISOString();
    const run = addTasks(createRun({ id: "RDEADBEEF", leadAgentId: "lead", workspaceId: "ws", title: "QA", mode: "team", now: at }),
      [{ title: "Inspect the page", role: "qa" }], "lead", at).run;
    run.projectId = "web";
    const task = run.tasks[0];
    task.state = "done";
    task.uiCheck = { state: "waiting", check: 1, since: at, evidenceCount: 0, role: "qa", resolutionGeneration: 0,
      undoneResolution: null, effective: "send-to-owner" };
    const target = { runId: run.id, taskId: task.id, check: 1 };
    const receipt: AppliedReceipt = { ...target, projectId: "web", decisionId: "ui-below", itemId: null,
      resolutionGeneration: 1, commitSequence: 1, revision: 1, at, point: "uicheck", question: "Pass the UI check?",
      answer: "pass", ...decisionLabels("uicheck", "pass"), score: 0.71, note: "Looks right", latencyMs: 42,
      outcome: "sent-to-you", effect: { kind: "none" } };
    const log = createDecisionLog({ stateRoot, clock: () => jevNow, store: { get: () => run },
      readSettings: async () => ({ enabled: true, model: "jev-latest", threshold: 0.85 }),
      writer: { recordOnce: async id => ({ id }) }, onChange() {}, receipts: { pending: async () => [receipt], async complete() {} } });
    await log.record(receipt);
    const advice = await log.adviceFor("web", target, "uicheck");
    if (!advice) throw new Error("Waiting UI check did not project its decision.");
    process.stdout.write(JSON.stringify(advice));
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}
void project();
