import { call } from "../../../orca";
import type { BoardGo } from "../../tabs";
import { buildAutomationRows, lastRunText } from "../automations-model";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";

const automationStatus = {
  installed: "Installed",
  "not-created": "Not created",
  unconfigured: "No GitHub repository configured",
  unverified: "Status unverified",
};
const automationDescription = {
  "Intake sweep": "Claims new work and routes it.",
  "GitHub label trigger": "Starts the sweep when an issue gets the label.",
  "Stage hand-off": "Moves an item on after a stage event.",
};

export function Automations({ projectId, settings, go }: SettingsSectionProps) {
  const probe = useSettingsRead(projectId, () => call("intakeAutomations", { projectId }));
  const summary = useSettingsRead(projectId, () => call("factorySummary", { projectId }));
  const history = summary.error ? null : summary.value ?? undefined;
  const { rows, reason } = buildAutomationRows(settings.intake, probe.value ?? undefined, history, Date.now());
  return <section aria-label="Automations">
    <div className="bs-section-head" data-icon="automations"><span aria-hidden="true">↻</span><div><h3>Automations</h3><p>Orca automations the factory owns. The sweep's precheck is <code>orca-conductor factory pending</code>.</p></div></div>
    <p className="bs-note">Automations are read-only.</p>
    {probe.error && <ReadError retry={probe.retry}>Could not load automations: {probe.error}</ReadError>}
    {summary.error && <ReadError retry={summary.retry}>Could not load automation history: {summary.error}</ReadError>}
    {summary.value?.problems?.map((problem) => <p className="bs-note" key={problem}>{problem}</p>)}
    {reason && <p className="bs-note">{reason}</p>}
    {!probe.value && !probe.error && <p className="bs-note" role="status">Loading automation status…</p>}
    {rows.length > 0 && <table className="bs-table bs-automations"><thead><tr><th scope="col">Automation</th><th scope="col">Configured trigger</th><th scope="col">Runs as configured</th><th scope="col">Last run</th><th scope="col">Status</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.name} className={row.needs ? "bs-inactive" : undefined}>
        <th scope="row">{row.name}<small>{automationDescription[row.name]}</small>{row.needs && <small className="bs-warning">{row.needs === "github" ? "Needs GitHub intake" : "Needs GitHub or manual intake"} · <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "intake" })}>Intake →</button></small>}</th>
        <td>{row.trigger}</td><td>{row.runs ?? "Conductor"}</td><td className={row.lastRun.state === "error" ? "bs-bad" : undefined}>{lastRunText(row.lastRun)}</td>
        <td><span className="bs-badge" data-state={row.chip}>{automationStatus[row.chip]}</span></td>
      </tr>)}</tbody>
    </table>}
  </section>;
}
