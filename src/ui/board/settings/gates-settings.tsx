import type { FactorySettings } from "../../../shared/factory-settings";

export interface GatesSettingsProps {
  gates: FactorySettings["gates"];
}

function duration(hours: number): string {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  return `${hours} h`;
}

export function GatesSettings({ gates }: GatesSettingsProps) {
  const time = duration(gates.escalateAfterHours);
  return <section aria-label="Gates and guardrails">
    <h3>Gates and guardrails</h3>
    <p>What needs you, and when the factory stops and asks.</p>
    <dl>
      <dt>Plan approval</dt><dd>Development plans wait for you before build starts. <strong>{gates.planApproval ? "On" : "Off"}</strong>{!gates.planApproval && <p>Off: plans go straight to Build. Merge and release still wait for you.</p>}</dd>
      <dt>Merge and release</dt><dd>The factory never merges or releases on its own. <strong>Always on</strong></dd>
      <dt>Rework limit per stage</dt><dd>Rounds a stage may be sent back before it escalates to you. <strong>{gates.reworkLimit} rounds</strong></dd>
      <dt>Escalate after</dt><dd>Time an item may sit in one stage. <strong>{time}</strong></dd>
      <dt>One item per worktree</dt><dd>Each work item gets its own Orca worktree and branch. <strong>Always on</strong></dd>
    </dl>
    <p>Two limits can send an item to you, and the first one reached wins: the rework limit after {gates.reworkLimit} rounds, or {time} in one stage.</p>
  </section>;
}
