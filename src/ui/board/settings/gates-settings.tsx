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
    <div className="bs-section-head" data-icon="gates"><span aria-hidden="true">⬡</span><div><h3>Gates and guardrails</h3><p>What needs you, and when the factory stops and asks.</p></div></div>
    <dl className="bs-rows">
      <div><dt>Plan approval<small>{gates.planApproval ? "Plans wait for you at a plan gate." : "Plan gates are skipped. Merge and release still wait for you."}</small></dt><dd><span className="bs-badge">{gates.planApproval ? "On" : "Off"}</span></dd></div>
      <div><dt>Merge and release<small>The factory never merges or releases on its own.</small></dt><dd><span className="bs-badge bs-warning">Always on</span></dd></div>
      <div><dt>Default rework limit<small>Rounds before a stage escalates, unless its stage or incoming link sets a limit.</small></dt><dd>{gates.reworkLimit} rounds</dd></div>
      <div><dt>Escalate after<small>Time an item may sit in one stage.</small></dt><dd>{time}</dd></div>
      <div><dt>One item per worktree<small>Each work item gets its own Orca worktree and branch.</small></dt><dd><span className="bs-badge">Always on</span></dd></div>
    </dl>
    <p className="bs-note-box">Two limits can send an item to you: the applicable rework limit, or {time} in one stage. The first one reached wins.</p>
  </section>;
}
