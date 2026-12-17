import { settingsPathEntry } from "../../../../shared/board-settings";
import { t } from "../../../i18n";
import { SelectField, Stepper, Switch, Unsaved } from "../controls";
import type { SettingsSectionProps } from "./index";

const escalationPath = ["gates", "escalateAfterHours"];
const duration = (hours: number) => settingsPathEntry(escalationPath)!.valueText(hours, escalationPath);

export function Gates({ settings: { gates, quietHours, stallWatch }, draft, disabled }: SettingsSectionProps) {
  const time = duration(gates.escalateAfterHours);
  return <section aria-label="Gates and guardrails">
    <div className="bs-section-head" data-icon="gates"><span aria-hidden="true">⬡</span><div><h3>Gates and guardrails</h3><p>What needs you, and when the factory stops and asks.</p></div></div>
    <dl className="bs-rows">
      <div><dt>Plan approval<small>{gates.planApproval ? "Plans wait for you at a plan gate." : "Plan gates are skipped. Merge and release still wait for you."}</small><Unsaved draft={draft} path={["gates", "planApproval"]} saved={gates.planApproval} /></dt><dd><Switch draft={draft} path={["gates", "planApproval"]} label="Plan approval" saved={gates.planApproval} disabled={disabled} /></dd></div>
      <div><dt>Merge and release<small>The factory never merges or releases on its own.</small></dt><dd><span className="bs-badge bs-warning">Always on</span></dd></div>
      <div><dt>Default rework limit<small>Rounds before a stage escalates, unless its stage or incoming link sets a limit.</small><Unsaved draft={draft} path={["gates", "reworkLimit"]} saved={gates.reworkLimit} /></dt><dd><Stepper draft={draft} path={["gates", "reworkLimit"]} label="Default rework limit" saved={gates.reworkLimit} disabled={disabled} min={1} max={5} step={1} unit="rounds" /></dd></div>
      <div><dt>Escalate after<small>Time an item may sit in one stage.</small><Unsaved draft={draft} path={["gates", "escalateAfterHours"]} saved={gates.escalateAfterHours} /></dt><dd><SelectField draft={draft} path={escalationPath} label="Escalate after" saved={gates.escalateAfterHours} disabled={disabled} choices={[1, 2, 4, 8, 24, 72].map(value => ({ value, label: duration(value) }))} /></dd></div>
      <div><dt>One item per worktree<small>Each work item gets its own Orca worktree and branch.</small></dt><dd><span className="bs-badge">Always on</span></dd></div>
    </dl>
    <div className="bs-note-box stack">
      <p>{stallWatch.enabled ? t("board.settings.gates.limits3", {
        nudges: t("board.settings.gates.nudges", { count: stallWatch.maxNudges }),
        rounds: t("board.settings.gates.rounds", { count: gates.reworkLimit }), time,
      }) : <>Two limits can send an item to you: the applicable rework limit, or {time} in one stage. The first one reached wins.</>}</p>
      {quietHours.enabled && <p className="muted small">{t("board.settings.gates.quietClocks", { time })}</p>}
    </div>
  </section>;
}
