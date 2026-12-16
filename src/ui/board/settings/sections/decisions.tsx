import type { DecisionFallback, DecisionPointId } from "../../../../shared/factory-settings";
import { settingsPathEntry, STUCK_FALLBACK_CHOICES } from "../../../../shared/board-settings";
import { t } from "../../../i18n";
import { SelectField, Unsaved } from "../controls";
import type { SettingsSectionProps } from "./index";

const points: readonly { id: DecisionPointId; asked: string }[] = [
  { id: "route", asked: "Which workstream and stage a new item goes to" },
  { id: "plancheck", asked: "Whether a plan is complete enough to reach your gate" },
  { id: "exit", asked: "Whether a stage met its exit condition" },
  { id: "cmdcheck", asked: "Whether an unclear command result (timeout, flaky output) passed" },
  { id: "uicheck", asked: "Whether a UI test passed, from the tester's report and screenshots" },
  { id: "docscheck", asked: "Whether the docs match the code before the Review gate" },
  { id: "rolestart", asked: "Whether a role's start condition holds before the lead starts it" },
  { id: "stuck", asked: t("board.settings.stuck.asked") },
];

export function Decisions({ decisions, settings, draft, disabled, go }: SettingsSectionProps) {
  return <section aria-label="Decisions">
    <div className="bs-section-head" data-icon="decisions"><span aria-hidden="true">◆</span><div><h3>Decisions</h3><p>What the factory does when a rule cannot answer a question.</p></div></div>
    <p className="bs-note-box bs-dashed">Decisions are off. Until a decision model is connected, you and the team leads make every call; each point below says what happens when it is asked.</p>
    <table className="bs-table bs-decisions">
      <thead><tr><th scope="col">Decision point</th><th scope="col">Asked when</th><th scope="col">Otherwise</th></tr></thead>
      <tbody>{points.map(({ id, asked }) => {
        const point = decisions.find((item) => item.id === id);
        if (!point) return null;
        const path = ["decisions", id, "fallback"];
        const isStuck = id === "stuck";
        const defaultValue = isStuck ? "escalate" : id === "exit" || id === "rolestart" ? "team-lead" : "send-to-owner";
        const stored = settings.decisions[id]?.fallback;
        const saved = isStuck ? stored === "hold" ? "hold" : "escalate" : stored ?? defaultValue;
        const chosen = draft.read(path) ?? defaultValue;
        const selected = isStuck && chosen !== "hold" ? "escalate" : chosen;
        const decisionDraft = { ...draft, read: () => selected, change: (_path: readonly string[], value: unknown) => {
          if (isStuck && value === saved) {
            if (stored === undefined) draft.remove(path);
            else draft.change(path, stored);
          } else if (!isStuck && value === defaultValue) draft.remove(path);
          else draft.change(path, value);
        } };
        const options: readonly DecisionFallback[] = isStuck ? STUCK_FALLBACK_CHOICES
          : id === "rolestart" ? ["team-lead", "hold"] : id === "exit" ? ["team-lead", "send-to-owner", "hold"] : ["send-to-owner", "hold"];
        return <tr key={id}><th scope="row">{point.name}<Unsaved draft={decisionDraft} path={path} saved={saved} /></th>
          <td className="bs-asked">{asked}{isStuck && <div className="row wrap"><small>{t("board.settings.stuck.policyFirst")}</small><button type="button" className="btn sm" onClick={() => go({ tab: "settings", section: "agents" })}>{t("board.settings.stuck.agentsLink")}</button></div>}</td>
          <td><SelectField draft={decisionDraft} path={path} label={point.name} saved={saved} disabled={disabled} choices={options.map(value => ({ value, label: settingsPathEntry(path)!.valueText(value, path) }))} /></td></tr>;
      })}</tbody>
    </table>
  </section>;
}
