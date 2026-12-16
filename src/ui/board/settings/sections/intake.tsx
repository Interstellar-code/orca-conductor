import type { CSSProperties } from "react";
import { call } from "../../../orca";
import { buildRoutingRows } from "../rules-model";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";

export function Intake({ projectId, settings, go, hasWorkstreams }: SettingsSectionProps) {
  const routing = useSettingsRead(projectId, () => call("routing", { projectId }));
  const workstreams = useSettingsRead(projectId, () => call("workstreams", { projectId }));
  const details = routing.value?.ok && "rules" in routing.value ? routing.value : undefined;
  const routingError = routing.error ?? (routing.value && !routing.value.ok ? routing.value.error.message : null);
  const { rows, manual } = buildRoutingRows(settings.routing.rules, details, workstreams.value?.workstreams ?? []);
  const noRule = details?.fallback === "escalate" ? "Escalate to you" : "Needs routing — pick a route in sidebar Approvals";
  const { github, manual: manualIntake } = settings.intake;
  return <section aria-label="Intake">
    <div className="bs-section-head" data-icon="intake"><span aria-hidden="true">↳</span><div><h3>Intake</h3><p>Where work items come from and where they go first.</p></div></div>
    <dl className="bs-rows"><div><dt>GitHub issues<small>{github.repository ? <code>{github.repository}</code> : "No GitHub repository configured"} · label: <code>{github.label}</code></small></dt><dd><span className="bs-badge">{github.enabled && github.repository ? "On" : "Off"}</span></dd></div>
      <div><dt>Manual<small>You add a request from the Inbox or with <code>orca-conductor intake add</code>.</small></dt><dd><span className="bs-badge">{manualIntake.enabled ? "On" : "Off"}</span></dd></div></dl>
    {(!github.enabled || !github.repository) && !manualIntake.enabled && <p className="bs-warning">Both sources are off. Nothing new joins the factory.</p>}
    <h4>Routing rules</h4>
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
