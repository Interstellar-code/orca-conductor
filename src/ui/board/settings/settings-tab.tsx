import { useEffect, useState, type ReactNode } from "react";
import type { BoardTab } from "../../../shared/board-views";
import type { FactorySettings } from "../../../shared/factory-settings";
import { call } from "../../orca";
import { RefreshEpoch, usePolled } from "../../panel/use-polled";
import type { BoardGo, BoardTabProps } from "../tabs";
import { buildAutomationRows } from "./automations-model";
import { DecisionsSettings } from "./decisions-settings";
import { GatesSettings } from "./gates-settings";
import { buildRoutingRows } from "./rules-model";
import "./settings.css";

const sections = [
  { id: "automations", title: "Automations", group: "Factory" },
  { id: "intake", title: "Intake", group: "Factory" },
  { id: "archive", title: "Archive", group: "Factory" },
  { id: "gates", title: "Gates and guardrails", group: "Safety" },
  { id: "decisions", title: "Decisions", group: "Safety" },
] as const;
const repairable = ["invalid_json", "invalid_settings", "unsupported_version", "read_failed"];

function useSettingsRead<T>(projectId: string, read: () => Promise<T>) {
  const result = usePolled(projectId, read, 15_000);
  const { retry } = result;
  useEffect(() => {
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [retry]);
  return result;
}

function ReadError({ children, retry }: { children: ReactNode; retry: () => void }) {
  return <div className="bs-alert" role="alert"><div>{children}</div><button type="button" className="btn sm" onClick={retry}>Retry</button></div>;
}

function SettingsHeader({ children }: { children?: ReactNode }) {
  return <header className="bs-head"><div><h2>Factory settings</h2><p className="muted">What runs on a schedule, where work comes from, and where it stops for you. Saved in <code>.conductor/factory.json</code> in this project.</p></div><p className="bs-readonly">Read-only</p>{children}</header>;
}

export function SettingsTab({ scope, route, go, refreshKey, hasTab }: BoardTabProps & { hasTab: (id: BoardTab) => boolean }) {
  const projectId = "projectId" in scope ? scope.projectId : null;
  const selected = route.tab === "settings" ? sections.find(({ id }) => id === route.section)?.id ?? "automations" : "automations";
  return <section className="stack bs-settings">
    {!projectId ? <><SettingsHeader /><p>Settings belong to one project. Pick a project in the header.</p></> : <RefreshEpoch.Provider value={refreshKey}>
      <ProjectSettings key={projectId} projectId={projectId} section={selected} go={go} hasWorkstreams={hasTab("workstreams")} />
    </RefreshEpoch.Provider>}
  </section>;
}

type Section = (typeof sections)[number]["id"];
function ProjectSettings({ projectId, section, go, hasWorkstreams }: { projectId: string; section: Section; go: BoardGo; hasWorkstreams: boolean }) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("factorySettings", { projectId }));
  const [openError, setOpenError] = useState<string | null>(null);
  const failure = value && !value.ok ? value.error : null;
  const canOpen = value?.ok ? value.source === "file" : failure && repairable.includes(failure.code);
  return <>
    <SettingsHeader>{canOpen && <button type="button" className="btn sm" onClick={() => {
      setOpenError(null);
      void call("settingsOpenFile", { projectId }).then((result) => {
        if (!result.ok) setOpenError(result.error ?? "Could not open factory.json.");
      }, (reason: unknown) => setOpenError(reason instanceof Error ? reason.message : String(reason)));
    }}>Open factory.json</button>}</SettingsHeader>
    {openError && <p className="bs-alert" role="alert">{openError}</p>}
    {failure && <ReadError retry={retry}>{failure.message}{failure.path && <div><code>{failure.path}</code></div>}</ReadError>}
    {error && <ReadError retry={retry}>Could not load settings: {error}</ReadError>}
    {!value && !error && <p className="small muted" role="status">Loading settings…</p>}
    {value?.ok && <>
      {value.source === "defaults" && <p className="bs-note">No factory.json yet. These are the defaults.</p>}
      <div className="bs-layout">
        <nav className="bs-nav" aria-label="Settings sections">
          {(["Factory", "Safety"] as const).map((group) => <div className="bs-nav-group" key={group}><h3>{group}</h3>{sections.filter((item) => item.group === group).map((item) => <button key={item.id} type="button" className="bs-nav-item" aria-current={section === item.id ? "page" : undefined} onClick={() => go({ tab: "settings", section: item.id })}>{item.title}</button>)}</div>)}
        </nav>
        <div className="bs-panel">
          {section === "automations" && <Automations projectId={projectId} intake={value.settings.intake} go={go} />}
          {section === "intake" && <Intake projectId={projectId} settings={value.settings} go={go} hasWorkstreams={hasWorkstreams} />}
          {section === "archive" && <ArchiveSettings projectId={projectId} settings={value.settings.archive} />}
          {section === "gates" && <GatesSettings gates={value.settings.gates} />}
          {section === "decisions" && <DecisionsSettings decisions={value.decisions} />}
        </div>
      </div>
    </>}
  </>;
}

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
function Automations({ projectId, intake, go }: { projectId: string; intake: FactorySettings["intake"]; go: BoardGo }) {
  const probe = useSettingsRead(projectId, () => call("intakeAutomations", { projectId }));
  const summary = useSettingsRead(projectId, () => call("factorySummary", { projectId }));
  const history = summary.error ? null : summary.value ?? undefined;
  const { rows, reason } = buildAutomationRows(intake, probe.value ?? undefined, history, Date.now());
  return <section aria-label="Automations">
    <div className="bs-section-head" data-icon="automations"><span aria-hidden="true">↻</span><div><h3>Automations</h3><p>Orca automations the factory owns. The sweep's precheck is <code>orca-conductor factory pending</code>.</p></div></div>
    {probe.error && <ReadError retry={probe.retry}>Could not load automations: {probe.error}</ReadError>}
    {summary.error && <ReadError retry={summary.retry}>Could not load automation history: {summary.error}</ReadError>}
    {summary.value?.problems?.map((problem) => <p className="bs-note" key={problem}>{problem}</p>)}
    {reason && <p className="bs-note">{reason}</p>}
    {!probe.value && !probe.error && <p className="bs-note" role="status">Loading automation status…</p>}
    {rows.length > 0 && <table className="bs-table bs-automations"><thead><tr><th scope="col">Automation</th><th scope="col">Configured trigger</th><th scope="col">Runs as configured</th><th scope="col">Last run</th><th scope="col">Status</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.name} className={row.needs ? "bs-inactive" : undefined}>
        <th scope="row">{row.name}<small>{automationDescription[row.name]}</small>{row.needs && <small className="bs-warning">{row.needs === "github" ? "Needs GitHub intake" : "Needs GitHub or manual intake"} · <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "intake" })}>Intake →</button></small>}</th>
        <td>{row.trigger}</td><td>{row.runs ?? "Conductor"}</td><td className={row.lastRun.state === "error" ? "bs-bad" : undefined}>{row.lastRun.state === "never" ? "Never" : row.lastRun.state === "unavailable" ? "History unavailable" : row.lastRun.state === "loading" ? "Loading history…" : [row.lastRun.state, row.lastRun.age, row.lastRun.reason, row.lastRun.detail].filter(Boolean).join(" · ")}</td>
        <td><span className="bs-badge" data-state={row.chip}>{automationStatus[row.chip]}</span></td>
      </tr>)}</tbody>
    </table>}
  </section>;
}

function Intake({ projectId, settings, go, hasWorkstreams }: { projectId: string; settings: FactorySettings; go: BoardGo; hasWorkstreams: boolean }) {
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
        <td><span className="bs-badge">{row.color && <span className="bs-swatch" aria-hidden="true" style={{ backgroundColor: row.color }} />}{row.workstreamName}</span></td>
        <td>{row.firstStage ?? "Unavailable"}</td>
      </tr>)}
    </tbody></table>}
    {manual && details && <p className="bs-note-box"><strong>{manual.when}:</strong> {manual.workstream}. If no rule matches: {noRule}. <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "decisions" })}>Settings › Decisions →</button></p>}
    {hasWorkstreams && <p className="bs-note-box">Hand-offs between workstreams are drawn on the canvas with each stage's team and exit check. <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "workstreams", projectId }, { from: "settings" })}>Open the Workstreams canvas →</button></p>}
  </section>;
}

function size(bytes: number): string {
  const unit = bytes >= 1e9 ? [1e9, "GB"] as const : bytes >= 1e6 ? [1e6, "MB"] as const : bytes >= 1e3 ? [1e3, "KB"] as const : [1, "B"] as const;
  return `${(bytes / unit[0]).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit[1]}`;
}

function ArchiveSettings({ projectId, settings }: { projectId: string; settings: FactorySettings["archive"] }) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("archiveRetention", { projectId }));
  const { keepDays, keepAtLeast } = settings;
  const previewError = error ?? (value && !value.ok ? value.error.message : null);
  const current = value?.ok && value.keepDays === keepDays && value.keepAtLeast === keepAtLeast ? value : null;
  return <section aria-label="Archive">
    <div className="bs-section-head" data-icon="archive"><span aria-hidden="true">▤</span><div><h3>Archive</h3><p>How long ended runs stay in the Archive tab.</p></div></div>
    <div className="bs-note-box stack">
      <dl className="bs-rows"><div><dt>Keep ended runs</dt><dd>{keepDays === null ? "Forever" : `${keepDays} days`}</dd></div>
        <div><dt>Always keep at least<small>The newest runs stay even when they are older than the limit.</small></dt><dd>{keepAtLeast} runs</dd></div></dl>
      <p>Runs linked to an open item are never removed.</p>
      {keepDays === null && <p>Runs are not deleted automatically.</p>}
      {previewError ? <ReadError retry={retry}>Could not load clean-up preview: {previewError}</ReadError> : !current ? <p className="bs-note" role="status">Loading clean-up preview…</p> : <>
        {keepDays !== null && <p role="status">{current.wouldRemove ? `Next clean-up would remove ${current.wouldRemove} runs (about ${size(current.wouldRemoveBytes)}).` : `Nothing would be removed. ${current.ended} ended runs are kept.`}</p>}
        {current.keptByOpenItem > 0 && <p>{current.keptByOpenItem} kept for open items.</p>}
        {current.keptByMinimum > 0 && <p className="bs-warning">{current.keptByMinimum} kept by the minimum, even though they are older than {keepDays} days.</p>}
        {current.keptByChain > 0 && <p>{current.keptByChain} kept to preserve run history.</p>}
      </>}
      {value?.ok && <><p>Last clean-up on this host: {value.last ? `${new Date(value.last.at).toLocaleString()} · ${value.last.removed} removed` : "Never"}</p>
        {value.last?.error && <p className="bs-alert" role="alert">The last host clean-up reported an error: {value.last.error}</p>}</>}
    </div>
    <div className="bs-note-box"><h4>Where it is kept</h4><p>Run files stay {value?.ok ? <>under <code>{value.storePath}</code></> : "on the host that ran them"}. Use Export in the Archive tab for Markdown or JSON. Nothing is written into the repo.</p></div>
  </section>;
}
