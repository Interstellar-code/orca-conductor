import type { CSSProperties } from "react";
import { FieldError, Switch, TextField, Unsaved } from "../controls";
import { call } from "../../../orca";
import { buildRoutingRows } from "../rules-model";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";

export function Intake({ projectId, settings, go, hasWorkstreams, draft, disabled }: SettingsSectionProps) {
  const routing = useSettingsRead(projectId, () => call("routing", { projectId }));
  const workstreams = useSettingsRead(projectId, () => call("workstreams", { projectId }));
  const details = routing.value?.ok && "rules" in routing.value ? routing.value : undefined;
  const routingError = routing.error ?? (routing.value && !routing.value.ok ? routing.value.error.message : null);
  const { rows, manual } = buildRoutingRows(settings.routing.rules, details, workstreams.value?.workstreams ?? []);
  const noRule = details?.fallback === "escalate" ? "Escalate to you" : "Needs routing — pick a route in sidebar Approvals";
  const { github, manual: manualIntake } = settings.intake;
  return <section aria-label="Intake">
    <div className="bs-section-head" data-icon="intake"><span aria-hidden="true">↳</span><div><h3>Intake</h3><p>Where work items come from and where they go first.</p></div></div>
    <dl className="bs-rows">
      {([
        { path: ["intake", "github", "enabled"], label: "GitHub issues", description: "New issues with the label join the factory.", saved: github.enabled, control: "switch" },
        { path: ["intake", "github", "repository"], label: "Repository", description: "owner/name", saved: github.repository, control: "text" },
        { path: ["intake", "github", "label"], label: "Label", description: "1 to 50 characters, no comma", saved: github.label, control: "text" },
        { path: ["intake", "manual", "enabled"], label: "Manual requests", description: "You add a request from the Inbox or the command line.", saved: manualIntake.enabled, control: "switch" },
      ] as const).map(row => <div key={row.label}><dt>{row.label}<small>{row.description}</small><Unsaved draft={draft} path={row.path} saved={row.saved} /><FieldError draft={draft} path={row.path} /></dt><dd>{row.control === "switch" ? <Switch {...row} draft={draft} disabled={disabled} /> : <TextField {...row} draft={draft} disabled={disabled} />}</dd></div>)}
    </dl>
    {Boolean(draft.read(["intake", "github", "enabled"])) && !draft.read(["intake", "github", "repository"]) && <p className="bs-note">GitHub intake is off until a repository is configured.</p>}
    {(!draft.read(["intake", "github", "enabled"]) || !draft.read(["intake", "github", "repository"])) && !draft.read(["intake", "manual", "enabled"]) && <p className="bs-warning">Both sources are off. Nothing new joins the factory.</p>}
    <h4>Routing rules</h4><p className="bs-note">Routing rules are read-only.</p>
    {routingError && <ReadError retry={routing.retry}>Could not load routing: {routingError}</ReadError>}
    {workstreams.error && <ReadError retry={workstreams.retry}>Could not load workstreams: {workstreams.error}</ReadError>}
    {!rows.length ? <p className="bs-note">No routing rules.</p> : <table className="bs-table bs-routing"><thead><tr><th scope="col">When</th><th scope="col">Goes to</th><th scope="col">First stage</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.id} className={row.active === false ? "bs-inactive" : undefined}>
        <td><div className="bs-conditions">{row.whenChips.map((chip, i) => <span className="bs-condition" key={i}>{chip.join && <span className="muted">{chip.join}</span>} <code>{chip.field === "files-under" ? "files under" : chip.field}: {chip.value}</code></span>)}</div>{row.problem && <small className="bs-warning">Inactive: {row.problem}</small>}</td>
        <td>{row.color && row.active !== false ? <span className="bs-badge bs-tone" style={{ "--bs-tone": row.color } as CSSProperties}>{row.workstreamName}</span> : <span className="bs-badge">{row.workstreamName}</span>}</td>
        <td>{row.firstStage ?? "Unavailable"}</td>
      </tr>)}
    </tbody></table>}
    {manual && details && <p className="bs-note-box"><strong>{manual.when}:</strong> {manual.workstream}. If no rule matches: {noRule}. <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "decisions" })}>Settings › Decisions →</button></p>}
    {hasWorkstreams && <div className="bs-note-box bs-handoff">
      <span>Hand-offs between workstreams, such as Triage sending a bug that is too big to Development › Planning, are drawn on the Workstreams canvas with each stage's team and exit check.</span>
      <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "workstreams", projectId }, { from: "settings" })}>Open the Workstreams canvas →</button>
    </div>}
  </section>;
}
