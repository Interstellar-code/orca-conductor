import { t } from "../../../i18n";
import { Badge } from "../../../kit";
import { call } from "../../../orca";
import { buildAutomationRows, lastRunText } from "../automations-model";
import { FieldError, SelectField, Switch, TimeField, Unsaved } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";
import "./automations-digest.css";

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

const quietEnabled = ["quietHours", "enabled"];
const stallEnabled = ["stallWatch", "enabled"];
const stallMinutes = ["stallWatch", "silentMinutes"];
const digestEnabled = ["digest", "enabled"];
const digestAt = ["digest", "at"];
const minutes = (count: number) => t("board.settings.automations.stallMinutes", { count });
const minuteChoices = [5, 10, 15, 30, 60].map(value => ({ value, label: minutes(value) }));

function QuietHours({ settings: { quietHours }, draft, disabled }: Pick<SettingsSectionProps, "settings" | "draft" | "disabled">) {
  const title = t("board.settings.automations.quietTitle");
  return <div className="bs-note-box stack" role="group" aria-label={title}>
    <div className="row wrap between">
      <strong>{title}</strong>
      <Badge>{t("board.settings.automations.quietRange", { from: quietHours.from, to: quietHours.to })}</Badge>
      <Switch draft={draft} path={quietEnabled} label={title} saved={quietHours.enabled} disabled={disabled} />
    </div>
    <p className="muted small">{t("board.settings.automations.quietDescription")}</p>
    <Unsaved draft={draft} path={quietEnabled} saved={quietHours.enabled} />
    <div className="row top wrap">
      {(["from", "to"] as const).map(field => {
        const path = ["quietHours", field];
        const label = t(field === "from" ? "board.settings.automations.quietFrom" : "board.settings.automations.quietTo");
        return <label key={field} className="stack small">
          <span>{label}</span>
          <TimeField draft={draft} path={path} label={label} saved={quietHours[field]} disabled={disabled} />
          <Unsaved draft={draft} path={path} saved={quietHours[field]} />
          <FieldError draft={draft} path={path} />
        </label>;
      })}
    </div>
  </div>;
}

export function Automations({ projectId, settings, go, draft, disabled }: SettingsSectionProps) {
  const probe = useSettingsRead(projectId, () => call("intakeAutomations", { projectId }));
  const summary = useSettingsRead(projectId, () => call("factorySummary", { projectId }));
  const digestRuns = useSettingsRead(projectId, () => call("digestRows", { projectId }));
  const history = summary.error ? null : summary.value ?? undefined;
  const { stallWatch, digest } = settings;
  const { rows, reason, stallHistory, digestHistory } = buildAutomationRows(settings.intake, probe.value ?? undefined, history, Date.now(), stallWatch.enabled,
    { enabled: draft.read(digestEnabled) === true, rows: digestRuns.error ? null : digestRuns.value ?? undefined });
  const stallTitle = t("board.settings.automations.stallTitle");
  const digestTitle = t("board.settings.automations.digestTitle");
  return <section aria-label="Automations">
    <div className="bs-section-head" data-icon="automations"><span aria-hidden="true">↻</span><div><h3>Automations</h3><p>The sweep's precheck is <code>orca-conductor factory pending</code>.</p></div></div>
    <QuietHours settings={settings} draft={draft} disabled={disabled} />
    {probe.error && <ReadError retry={probe.retry}>Could not load automations: {probe.error}</ReadError>}
    {summary.error && <ReadError retry={summary.retry}>Could not load automation history: {summary.error}</ReadError>}
    {digestRuns.error && <ReadError retry={digestRuns.retry}>{t("board.settings.automations.digestRunError", { error: digestRuns.error })}</ReadError>}
    {summary.value?.problems?.map((problem) => <p className="bs-note" key={problem}>{problem}</p>)}
    {reason && <p className="bs-note">{reason}</p>}
    {!probe.value && !probe.error && <p className="bs-note" role="status">Loading automation status…</p>}
    <table className="bs-table bs-automations"><thead><tr><th scope="col">Automation</th><th scope="col">Configured trigger</th><th scope="col">Runs as configured</th><th scope="col">Last run</th><th scope="col">Status</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.name} className={row.needs ? "bs-inactive" : undefined}>
        <th scope="row">{row.name}<small>{automationDescription[row.name]}</small>{row.needs && <small className="bs-warning">{row.needs === "github" ? "Needs GitHub intake" : "Needs GitHub or manual intake"} · <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "intake" })}>Intake →</button></small>}</th>
        <td>{row.trigger}</td><td>{row.runs ?? "Conductor"}</td><td className={row.lastRun.state === "error" ? "bs-bad" : undefined}>{lastRunText(row.lastRun)}</td>
        <td><span className="bs-badge" data-state={row.chip}>{automationStatus[row.chip]}</span></td>
      </tr>)}
      <tr>
        <th scope="row">{stallTitle}<small>{t("board.settings.automations.stallDescription", { count: stallWatch.maxNudges })}</small></th>
        <td><div className="row wrap">
          <span>{t("board.settings.automations.stallTriggerBefore")}</span>
          <SelectField draft={draft} path={stallMinutes} label={t("board.settings.automations.stallAfter")} saved={stallWatch.silentMinutes} disabled={disabled} choices={minuteChoices} />
          <span>{t("board.settings.automations.stallTriggerAfter")}</span>
        </div>
          <Unsaved draft={draft} path={stallMinutes} saved={stallWatch.silentMinutes} />
          <FieldError draft={draft} path={stallMinutes} />
        </td>
        <td>{t("board.settings.automations.stallRunner")}</td>
        <td>{stallHistory}</td>
        <td><Switch draft={draft} path={stallEnabled} label={stallTitle} saved={stallWatch.enabled} disabled={disabled} />
          <Unsaved draft={draft} path={stallEnabled} saved={stallWatch.enabled} />
        </td>
      </tr>
      <tr className="bs-digest-schedule">
        <th scope="row">{digestTitle}<small>{t("board.activity.digest.description")}</small></th>
        <td><label className="row wrap">
          <span>{t("board.settings.automations.digestTrigger")}</span>
          <TimeField draft={draft} path={digestAt} label={t("board.settings.automations.digestTime")} saved={digest.at} disabled={disabled} />
        </label>
          <Unsaved draft={draft} path={digestAt} saved={digest.at} />
          <FieldError draft={draft} path={digestAt} />
        </td>
        <td>{t("board.settings.automations.stallRunner")}</td>
        <td>{digestHistory}</td>
        <td><Switch draft={draft} path={digestEnabled} label={digestTitle} saved={digest.enabled} disabled={disabled} />
          <Unsaved draft={draft} path={digestEnabled} saved={digest.enabled} />
        </td>
      </tr></tbody>
    </table>
  </section>;
}
