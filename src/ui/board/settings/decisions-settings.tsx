import type { DecisionFallback, DecisionPointId, ResolvedDecisionPoint } from "../../../shared/factory-settings";

const points: readonly { id: DecisionPointId; asked: string }[] = [
  { id: "route", asked: "Which workstream and stage a new item goes to" },
  { id: "plancheck", asked: "Whether a plan is complete enough to reach your gate" },
  { id: "exit", asked: "Whether a stage met its exit condition" },
  { id: "cmdcheck", asked: "Whether an unclear command result (timeout, flaky output) passed" },
  { id: "uicheck", asked: "Whether a UI test passed, from the tester's report and screenshots" },
  { id: "docscheck", asked: "Whether the docs match the code before the Review gate" },
  { id: "rolestart", asked: "Whether a role's start condition holds before the lead starts it" },
];

export function fallbackLabel(id: DecisionPointId, fallback: DecisionFallback | null): string {
  if (id === "route" && (fallback === "send-to-owner" || fallback === "hold")) return "Needs routing — pick a route in sidebar Approvals";
  switch (fallback) {
    case "send-to-owner": return "Sent to you";
    case "team-lead": return "Team lead decides";
    case "hold": return "Hold the item for you";
    case "escalate": return "Escalate to you";
    case null: return "Not available";
  }
}

export interface DecisionsSettingsProps {
  decisions: readonly ResolvedDecisionPoint[];
}

export function DecisionsSettings({ decisions }: DecisionsSettingsProps) {
  return <section aria-label="Decisions">
    <div className="bs-section-head" data-icon="decisions"><span aria-hidden="true">◆</span><div><h3>Decisions</h3><p>What the factory does when a rule cannot answer a question.</p></div></div>
    <article className="bs-note-box"><h4>Decisions are off</h4><p>No decision model is connected, so you and the team leads make every call. This is what the factory does at each point instead.</p></article>
    <table className="bs-table bs-decisions">
      <thead><tr><th scope="col">Decision point</th><th scope="col">Asked when</th><th scope="col">Otherwise</th></tr></thead>
      <tbody>{points.map(({ id, asked }) => {
        const point = decisions.find((item) => item.id === id);
        return point && <tr key={id}><th scope="row">{point.name}</th><td>{asked}</td><td><span className="bs-badge">{fallbackLabel(id, point.fallback)}</span></td></tr>;
      })}</tbody>
    </table>
  </section>;
}
