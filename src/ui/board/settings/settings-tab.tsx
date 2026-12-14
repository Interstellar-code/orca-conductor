import { useEffect, useState } from "react";
import type { FactorySettingsView, FactorySummary, RoutingView } from "../../../shared/views";
import type { IntakeAutomationsResult } from "../../../shared/intake";
import { call, onChanged } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { buildAutomationRows } from "./automations-model";
import { buildRoutingRows } from "./rules-model";
import "./settings.css";

const sections = [
  { id: "automations", title: "Automations", group: "Factory" },
  { id: "intake", title: "Intake", group: "Factory" },
  { id: "archive", title: "Archive", group: "Factory" },
  { id: "gates", title: "Gates and guardrails", group: "Safety" },
  { id: "decisions", title: "Decisions", group: "Safety" },
] as const;
type Section = (typeof sections)[number]["id"];
type Ready = Extract<FactorySettingsView, { ok: true }>;
type Reads = { settings: Ready; automations: IntakeAutomationsResult | null; summary: FactorySummary | null; routing: Extract<RoutingView, { ok: true }> | null; errors: string[] };
type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: Reads };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function SettingsTab({ scope, route, go, refreshKey }: BoardTabProps) {
  const projectId = "projectId" in scope ? scope.projectId : null;
  const [state, setState] = useState<State>({ kind: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setState({ kind: "loading" });
    const selector = { projectId };
    void Promise.allSettled([call("factorySettings", selector), call("intakeAutomations", selector), call("factorySummary", selector), call("routing", selector)] as const).then(([settings, automations, summary, routing]) => {
      if (!active) return;
      if (settings.status === "rejected") return setState({ kind: "error", message: message(settings.reason) });
      if (!settings.value.ok) return setState({ kind: "error", message: settings.value.error.message });
      const errors: string[] = [];
      if (automations.status === "rejected") errors.push(`Could not load automations: ${message(automations.reason)}`);
      if (summary.status === "rejected") errors.push(`Could not load automation history: ${message(summary.reason)}`);
      if (routing.status === "rejected") errors.push(`Could not load routing: ${message(routing.reason)}`);
      else if (!routing.value.ok) errors.push(`Could not load routing: ${routing.value.error.message}`);
      setState({ kind: "ready", data: { settings: settings.value, automations: automations.status === "fulfilled" ? automations.value : null, summary: summary.status === "fulfilled" ? summary.value : null, routing: routing.status === "fulfilled" && routing.value.ok && "rules" in routing.value ? routing.value : null, errors } });
    });
    return () => { active = false; };
  }, [projectId, refreshKey, refresh]);
  useEffect(() => {
    const reload = () => setRefresh((n) => n + 1);
    const unsubscribe = onChanged(reload);
    window.addEventListener("focus", reload);
    const timer = window.setInterval(reload, 15000);
    return () => { unsubscribe(); window.removeEventListener("focus", reload); window.clearInterval(timer); };
  }, []);
  const selected: Section = route.tab === "settings" && sections.some((section) => section.id === route.section) ? route.section as Section : "automations";
  return <section className="stack bs-settings">
    <header className="bs-head"><h2>Factory settings</h2><p className="muted">The factory's controls, saved in <code>.conductor/factory.json</code> in this project.</p><p className="bs-readonly">Read-only</p></header>
    {!projectId ? <p>Settings belong to one project. Pick a project in the header.</p> : state.kind === "loading" ? <p className="small muted" role="status">Loading settings…</p> : state.kind === "error" ? <div className="bs-alert" role="alert">{state.message} <button type="button" className="btn sm" onClick={() => setRefresh((n) => n + 1)}>Retry</button></div> : <>
      {state.data.settings.source === "defaults" ? <p className="bs-note">No factory.json yet. These are the defaults.</p> : <button type="button" className="btn sm bs-open" onClick={() => {
        setOpenError(null);
        void call("openTeamFile", { root: state.data.settings.root, file: ".conductor/factory.json" }).then((result) => { if (!result.ok) setOpenError(result.error ?? "Could not open factory.json."); }, (error: unknown) => setOpenError(message(error)));
      }}>Open factory.json</button>}
      {openError && <p className="bs-alert" role="alert">{openError}</p>}
      <div className="bs-layout">
        <nav className="bs-nav" aria-label="Settings sections">
          {["Factory", "Safety"].map((group) => <div className="bs-nav-group" key={group}><h3>{group}</h3>{sections.filter((section) => section.group === group).map((section) => <div key={section.id}><button type="button" className="bs-nav-item" aria-current={selected === section.id ? "page" : undefined} onClick={() => go({ tab: "settings", section: section.id })}>{section.title}</button></div>)}</div>)}
        </nav>
        <div className="bs-panel">
          {state.data.errors.map((error) => <p className="bs-alert" role="alert" key={error}>{error} <button type="button" className="btn sm" onClick={() => setRefresh((n) => n + 1)}>Retry</button></p>)}
          {selected === "archive"
            ? <ArchiveSettings key={projectId} projectId={projectId} refreshKey={refreshKey} settings={state.data.settings.settings.archive} />
            : <SettingsSection section={selected} data={state.data} go={go} />}
        </div>
      </div>
    </>}
  </section>;
}

function SettingsSection({ section, data, go }: { section: Exclude<Section, "archive">; data: Reads; go: BoardTabProps["go"] }) {
  const { settings, automations, summary, routing } = data;
  const values = settings.settings;
  if (section === "automations") {
    const rows = buildAutomationRows(values.intake, automations ?? undefined, summary ?? undefined, Date.now()).rows;
    return <section aria-label="Automations"><h3>Automations</h3><p>Orca automations the factory owns. Each runs a precheck command first and skips the run when there is nothing to do. The sweep's check is <code>orca-conductor factory pending</code>.</p>
      {automations?.reason && <p>{automations.reason}</p>}
      {rows.map((row) => <article className="bs-row" key={row.name}><h4>{row.name}</h4><p>Trigger: {row.trigger} · Runs as: {row.runs ?? "Conductor"}</p><p>Last run: {row.lastRun.state === "never" ? "Never" : [row.lastRun.state, row.lastRun.age, row.lastRun.reason, row.lastRun.detail].filter(Boolean).join(" · ")}</p><p>{automations?.automations.find((item) => item.name === row.name)?.status === "unconfigured" ? "No GitHub repository configured" : row.chip === "on" ? "On" : row.chip === "not-created" ? "Not created" : "Set up by hand"}</p>{row.needs && <p>{row.needs === "github" ? "Needs GitHub intake" : "Needs GitHub or manual intake"} · <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "intake" }, { from: "settings" })}>Intake →</button></p>}</article>)}
    </section>;
  }
  if (section === "intake") {
    const rows = buildRoutingRows(values.routing.rules, routing ?? undefined, []);
    return <section aria-label="Intake"><h3>Intake</h3><p>Where work items come from and where they go first.</p><p>GitHub issues: {values.intake.github.enabled ? "On" : "Off"} · {values.intake.github.repository ?? "this project's origin"} · label: {values.intake.github.label}</p><p>Manual: {values.intake.manual.enabled ? "On" : "Off"}. You add a request from the Inbox or with <code>orca-conductor intake add</code>.</p>{!values.intake.github.enabled && !values.intake.manual.enabled && <p>Both sources are off. Nothing new joins the factory.</p>}<h4>Routing rules</h4>{rows.rows.length === 0 && <p className="bs-none">No routing rules.</p>}{rows.rows.map((row) => <article className="bs-row" key={row.id}><p>{row.whenChips.map((chip, i) => <span className="bs-when" key={i}>{chip.join && ` ${chip.join} `}{chip.field}: {chip.value}</span>)} → {row.workstreamName} → {row.firstStage ?? "First stage unavailable"}</p>{row.problem && <p>{row.problem}</p>}</article>)}{rows.manual && <p className="bs-row">{rows.manual.when} → {rows.manual.workstream} → {rows.manual.firstStage}</p>}</section>;
  }
  if (section === "gates") return <section aria-label="Gates and guardrails"><h3>Gates and guardrails</h3><p>What needs you, and when the factory stops and asks.</p><p>Plan approval: {values.gates.planApproval ? "On" : "Off"}</p>{!values.gates.planApproval && <p>Off: plans go straight to Build. Merge and release still wait for you.</p>}<p>Merge and release: Always on</p><p>Rework limit per stage: {values.gates.reworkLimit} rounds</p><p>Escalate after: {values.gates.escalateAfterHours} h</p><p>One item per worktree: Always on</p><p>Two limits can send an item to you, and the first one reached wins: the rework limit after {values.gates.reworkLimit} rounds, or {values.gates.escalateAfterHours} h in one stage.</p></section>;
  if (section === "decisions") return <section aria-label="Decisions"><h3>Decisions</h3><p>What the factory does when a rule cannot answer a question.</p><h4>Decisions are off</h4><p>No decision model is connected, so you and the team leads make every call. This is what the factory does at each point instead.</p>{settings.decisions.filter((point) => ["route", "plancheck", "exit", "cmdcheck", "uicheck", "docscheck", "rolestart"].includes(point.id)).map((point) => <p key={point.id}>{point.name}: {point.fallback === "hold" ? "Hold the item for you" : point.fallback === "team-lead" ? "Team lead decides" : point.fallback === "escalate" ? "Escalate to you" : point.id === "route" ? "You pick in the Inbox" : "Sent to you"}</p>)}</section>;
  return null;
}

type Preview = Awaited<ReturnType<typeof call<"archiveRetention">>>;
function ArchiveSettings({ projectId, refreshKey, settings }: { projectId: string; refreshKey: BoardTabProps["refreshKey"]; settings: Ready["settings"]["archive"] }) {
  const [preview, setPreview] = useState<Preview | string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setPreview(null);
    void call("archiveRetention", { projectId }).then((result) => { if (active) setPreview(result); },
      (error: unknown) => { if (active) setPreview(message(error)); });
    return () => { active = false; };
  }, [projectId, refreshKey, retry]);
  const { keepDays, keepAtLeast } = settings;
  return <section aria-label="Archive"><h3>Archive</h3><p>How long ended runs stay in the Archive tab.</p>
    <dl className="bs-dl"><dt>Keep runs for</dt><dd>{keepDays === null ? "Forever" : `${keepDays} days`}</dd>
      <dt>Always keep at least</dt><dd>{keepAtLeast} runs</dd></dl>
    {keepDays === null && <p>Runs are not deleted automatically.</p>}
    {preview === null ? <p className="small muted" role="status">Loading clean-up preview…</p>
      : typeof preview === "string" || !preview.ok ? <p className="bs-alert" role="alert">Could not load clean-up preview: {typeof preview === "string" ? preview : preview.error.message} <button type="button" className="btn sm" onClick={() => setRetry((count) => count + 1)}>Retry</button></p>
      : <>
        {keepDays !== null && <p>Next clean-up would remove {preview.wouldRemove} runs ({preview.wouldRemoveBytes.toLocaleString()} bytes). {preview.keptByOpenItem} kept for open items; {preview.keptByMinimum} kept by the minimum.</p>}
        <p>Last clean-up: {preview.last ? `${new Date(preview.last.at).toLocaleString()} · ${preview.last.removed} removed` : "Never"}</p>
        {preview.last?.error && <p className="bs-alert" role="alert">{preview.last.error}</p>}
      </>}
  </section>;
}
