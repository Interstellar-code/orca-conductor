import { useCallback, useEffect, useRef, useState } from "react";
import type { ArchiveAction, ArchiveDetail, ArchivePage, ArchiveQuery, ArchiveRow, BoardTab } from "../../../shared/board-views";
import type { Run } from "../../../shared/collab";
import { toJson } from "../../../shared/json";
import { REOPEN_NOTE_MAX, trimReopenNote } from "../../../shared/work-items";
import { t } from "../../i18n";
import { call, onChanged, orca } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { followUpDraft } from "./follow-up-draft";
import "./archive.css";

type Query = ArchiveQuery & { allProjects?: boolean };
const request = <T,>(name: string, input: unknown): Promise<T> => orca().plugin.request(`api.${name}`, toJson(input));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const date = (value: string) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const duration = (row: ArchiveRow) => {
  const minutes = Math.max(0, Math.floor((Date.parse(row.endedAt ?? row.createdAt) - Date.parse(row.createdAt)) / 60000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};
const outcome = (row: ArchiveRow) => row.outcome ? t(`runEnd.outcome.${row.outcome}`) : "Unknown";
const location = (row: ArchiveRow) => [row.workstream?.name, row.stage].filter(Boolean).join(" › ");

const archiveReason: Record<Extract<ArchiveAction, { ok: false }>["reason"], string> = {
  "item-live": "This item is in a live run.",
  "item-moved": "This item has moved on from this run.",
  "item-shipped": "This item has already shipped.",
  "no-item": "This run was not linked to an item.",
  "item-gone": "The original item no longer exists.",
  "item-unavailable": "Could not verify the current state of the item.",
  "team-gone": "The original team session is no longer available.",
  "workspace-gone": "The original checkout is no longer available.",
};

type ArchiveTabProps = BoardTabProps & { hasTab(tab: BoardTab): boolean };

export function ArchiveTab(props: ArchiveTabProps) {
  const key = "allProjects" in props.scope ? "*" : props.scope.projectId ?? "";
  return <ScopedArchive key={key} {...props} />;
}

function ScopedArchive({ scope, route, refreshKey, go, hasTab, viewState, setViewState }: ArchiveTabProps) {
  const scopeKey = "allProjects" in scope ? "*" : scope.projectId;
  const saved = viewState as { scopeKey: string; selected: string } | undefined;
  const restored = saved?.scopeKey === scopeKey ? saved?.selected : undefined;
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [workstream, setWorkstream] = useState("");
  const [team, setTeam] = useState("");
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const [range, setRange] = useState("30");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [group, setGroup] = useState(false);
  const [page, setPage] = useState<ArchivePage | null>(null);
  const [selected, setSelected] = useState<string | null>((route.tab === "archive" ? route.run : undefined) ?? restored ?? null);
  const [detailResult, setDetail] = useState<{ runId: string; value: ArchiveDetail } | null>(null);
  const detail = detailResult?.runId === selected ? detailResult.value : null;
  const itemId = detail?.row.itemId;
  const liveRun = detail?.now?.runId;
  const openActivity = itemId && hasTab("activity") ? () => go({ tab: "activity", item: itemId }, { from: "archive" }) : undefined;
  const openLive = liveRun && hasTab("runs") ? () => go({ tab: "runs", run: liveRun }, { from: "archive" }) : undefined;
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [detailReload, setDetailReload] = useState(0);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [narrowDetail, setNarrowDetail] = useState(!!selected);
  const generation = useRef(0);
  const loaded = useRef(50);
  const query = useCallback((limit: number, cursor?: string): Query => ({
    ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }), q: debouncedSearch || undefined,
    workstream: workstream || undefined, team: team || undefined,
    outcome: outcomes.length ? outcomes as NonNullable<ArchiveQuery["outcome"]> : undefined,
    endedAfter: range === "any" ? undefined : new Date(Date.now() - Number(range) * 86400000).toISOString(), sort, limit, cursor,
  }), [scopeKey, debouncedSearch, workstream, team, outcomes, range, sort]);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    let timer: number | undefined;
    const unsubscribe = onChanged(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setReload(value => value + 1), 250);
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, []);
  useEffect(() => { loaded.current = 50; }, [query]);
  useEffect(() => {
    const id = ++generation.current;
    if (!scopeKey) { setPage(null); setLoading(false); return; }
    setLoading(true); setError(null); setNextError(null);
    const readLoaded = async () => {
      let result = await request<ArchivePage>("archiveRuns", query(Math.min(loaded.current, 200)));
      while (result.nextCursor && result.rows.length < loaded.current) {
        const next = await request<ArchivePage>("archiveRuns", query(Math.min(loaded.current - result.rows.length, 200), result.nextCursor));
        result = { ...next, rows: [...result.rows, ...next.rows] };
      }
      return result;
    };
    readLoaded().then(result => {
      if (id !== generation.current) return;
      setPage(result); loaded.current = result.rows.length || 50;
      setSelected(previous => previous && (result.rows.some(row => row.id === previous) || (route.tab === "archive" && route.run === previous)) ? previous : result.rows[0]?.id ?? null);
    }, reason => { if (id === generation.current) setError(message(reason)); }).finally(() => { if (id === generation.current) setLoading(false); });
    return () => { generation.current++; };
  }, [query, reload, refreshKey, scopeKey, route]);
  useEffect(() => {
    if (route.tab !== "archive" || !route.run) return;
    setSearch(""); setWorkstream(""); setTeam(""); setOutcomes([]); setRange("any"); setSelected(route.run);
  }, [route]);
  useEffect(() => {
    let active = true;
    setDetail(null); setDetailError(null);
    if (selected && scopeKey) call("archiveDetail", { runId: selected, ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }) }).then(result => {
      if (active) result ? setDetail({ runId: selected, value: result }) : setDetailError("Run not found.");
    }, reason => { if (active) setDetailError(message(reason)); });
    return () => { active = false; };
  }, [selected, detailReload, reload, refreshKey, scopeKey]);
  const select = (id: string) => {
    setActionNotice(null);
    setSelected(id);
    setNarrowDetail(true);
    setViewState({ scopeKey, selected: id });
  };
  async function loadMore() {
    if (!page?.nextCursor || more) return;
    setMore(true); setNextError(null);
    const id = generation.current;
    try {
      const next = await request<ArchivePage>("archiveRuns", query(50, page.nextCursor));
      if (id === generation.current) { setPage(previous => previous && ({ ...next, rows: [...previous.rows, ...next.rows] })); loaded.current += next.rows.length; }
    } catch (reason) { if (id === generation.current) setNextError(message(reason)); }
    finally { setMore(false); }
  }
  const groups = new Map<string, ArchiveRow[]>();
  for (const row of page?.rows ?? []) { const key = group && row.itemId ? row.itemId : `run:${row.id}`; groups.set(key, [...(groups.get(key) ?? []), row]); }
  if (!scopeKey) return <p>{t("app.noFocusedProject")}</p>;
  return <section className={`ba-layout ${narrowDetail ? "ba-show-detail" : ""}`}>
    <div className="ba-list">
      <h2>Archive</h2><p>Ended runs. The newest also show in Runs for a day.</p>
      <input className="input ba-search" aria-label="Search the archive by item, title, team, stage or notes" placeholder="Search item, title, team, stage, notes…" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="ba-filters">
        <label>Workstream <select className="select" value={workstream} onChange={event => setWorkstream(event.target.value)}><option value="">All</option><option value="none">None ({page?.facets.none ?? 0})</option>{page?.facets.workstreams.map(option => <option key={option.id} value={option.id}>{option.name} ({option.count})</option>)}</select></label>
        <label>Team <select className="select" value={team} onChange={event => setTeam(event.target.value)}><option value="">All</option>{page?.facets.teams.map(option => <option key={option.title}>{option.title}</option>)}</select></label>
        <label>Ended <select className="select" value={range} onChange={event => setRange(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="any">Any time</option></select></label>
        <label>Sort <select className="select" value={sort} onChange={event => setSort(event.target.value as typeof sort)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
      </div>
      <div className="ba-filters" aria-label="Outcomes">{["done", "partial", "failed", "cancelled", ...((page?.facets.unknown ?? 0) ? ["unknown"] : [])].map(value => <button key={value} type="button" className={`chip${outcomes.includes(value) ? " on" : ""}`} aria-pressed={outcomes.includes(value)} onClick={() => setOutcomes(old => old.includes(value) ? old.filter(item => item !== value) : [...old, value])}>{value === "unknown" ? "Unknown" : t(`runEnd.outcome.${value}`)}</button>)}</div>
      <label className="ba-group"><input type="checkbox" checked={group} onChange={event => setGroup(event.target.checked)} /> Group by work item</label>
      {loading && <p className="small muted" role="status">Loading archive…</p>}
      {error && <p className="ba-alert" role="alert">Could not load archive: {error} <button className="btn sm" onClick={() => setReload(value => value + 1)}>Retry</button></p>}
      {page && <><p className="ba-count">Showing {page.rows.length} of {page.total} ended runs</p>{!page.rows.length && !loading && <p className="ba-none">{search || team || workstream || outcomes.length || range !== "any" ? "No ended run matches. Clear the search or a filter, or pick a longer range." : "No ended runs yet."}</p>}
        {[...groups.entries()].map(([key, rows]) => <div className="ba-group-rows" key={key}>{group && rows[0].itemId && <h3>{rows[0].itemLabel} {rows[0].itemTitle} · {rows[0].itemRuns} runs</h3>}{rows.map(row => <button className="ba-row" type="button" key={row.id} aria-pressed={selected === row.id} onClick={() => select(row.id)}><span className="ba-row-top"><strong className={`ba-out ba-out-${row.outcome ?? "unknown"}`}>{outcome(row)}</strong> <b title={row.itemTitle || row.title}>{row.itemTitle || row.title}</b></span><span className="ba-when">{date(row.endedAt ?? row.createdAt)} · {duration(row)}</span><span className="ba-sub">{[row.itemLabel, location(row), row.team, row.tasks.total ? `tasks ${row.tasks.done}/${row.tasks.total}` : null, row.mode === "team" && row.rounds ? `review rounds ${row.round} of ${row.rounds}` : null].filter(Boolean).join(" · ")}</span></button>)}</div>)}
        {page.nextCursor && <button className="btn sm" disabled={more} onClick={() => void loadMore()}>Load older runs</button>}{nextError && <p className="ba-alert" role="alert">Could not load more runs: {nextError} <button className="btn sm" onClick={() => void loadMore()}>Retry</button></p>}</>}
    </div>
    <div className="ba-detail"><button className="btn sm ghost ba-back" onClick={() => setNarrowDetail(false)}>← Back to list</button>{actionNotice && <p className="ba-notice" role="status">{actionNotice}</p>}{selected && !detail && !detailError && <p className="small muted" role="status">Loading run…</p>}{detailError && <p className="ba-alert" role="alert">Could not load run: {detailError} <button className="btn sm" onClick={() => setDetailReload(value => value + 1)}>Retry</button></p>}{detail && <ArchiveDetailPane key={detail.row.id} detail={detail} select={select} scopeKey={scopeKey} openActivity={openActivity} openLive={openLive} onAction={(notice) => { setActionNotice(notice); setReload(value => value + 1); }} />}</div>
  </section>;
}

function ArchiveDetailPane({ detail, select, scopeKey, openActivity, openLive, onAction }: {
  detail: ArchiveDetail; select(id: string): void; scopeKey: string; openActivity?: () => void; openLive?: () => void; onAction(notice: string): void;
}) {
  const [tab, setTab] = useState("Members");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exported, setExported] = useState<{ filename: string; mime: string; text: string } | null>(null);
  const [savingExport, setSavingExport] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [followingUp, setFollowingUp] = useState(false);
  const [confirmation, setConfirmation] = useState<"reopen" | "follow-up" | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const exportGeneration = useRef(0);
  const [menu, setMenu] = useState(false);
  const exportControl = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: MouseEvent) => { if (!exportControl.current?.contains(event.target as Node)) setMenu(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", dismiss); document.removeEventListener("keydown", escape); };
  }, [menu]);
  useEffect(() => {
    if (confirmation) confirmButton.current?.focus();
  }, [confirmation]);
  const row = detail.row;
  async function reopenItem() {
    if (!detail.reopen.ok || reopening) return;
    setReopening(true); setReopenError(null);
    try {
      const result = await call("archiveReopen", {
        runId: row.id, ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }),
      });
      if (!result.ok) setReopenError(result.message);
      else { setConfirmation(null); onAction("Item reopened in the Inbox."); }
    } catch (reason) { setReopenError(message(reason)); }
    finally { setReopening(false); }
  }
  async function openReport() { setError(null); try { const result = await call("openReport", { runId: row.id }); if (!result.ok) setError(result.error ?? "Could not open report."); } catch (reason) { setError(message(reason)); } }
  async function exportRun(format: "markdown" | "json") {
    const generation = ++exportGeneration.current;
    setError(null); setNotice(null); setExported(null); setMenu(false);
    try {
      const file = await request<{ filename: string; mime: string; text: string }>("archiveExport", { runId: row.id, format, ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }) });
      if (generation === exportGeneration.current) setExported(file);
    } catch (reason) { if (generation === exportGeneration.current) setError(message(reason)); }
  }
  async function startFollowUp() {
    if (confirmation !== "follow-up" || !detail.followUp.ok || followingUp) return;
    setError(null); setNotice(null); setFollowingUp(true);
    try {
      const result = await call("archiveFollowUp", { runId: row.id, ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }) });
      if (result.ok) {
        setConfirmation(null);
        onAction("Follow-up lead opened. Review and confirm the brief there before members start.");
      } else setError(result.message);
    } catch (reason) { setError(message(reason)); }
    finally { setFollowingUp(false); }
  }
  async function prepareDraft() {
    setError(null); setDraft(null); setDraftBusy(true);
    try {
      const file = await request<{ text: string }>("archiveExport", { runId: row.id, format: "json", ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }) });
      setDraft(followUpDraft(JSON.parse(file.text) as Run, row.team));
    } catch (reason) { setError(message(reason)); }
    finally { setDraftBusy(false); }
  }
  async function copyExport() {
    if (!exported) return;
    const generation = exportGeneration.current;
    setError(null); setNotice(null);
    try { await navigator.clipboard.writeText(exported.text); if (generation === exportGeneration.current) setNotice("Copied to the clipboard."); }
    catch { if (generation === exportGeneration.current) setError("Could not copy. Please select and copy the exported text."); }
  }
  async function saveExport() {
    const files = orca().files;
    if (!exported || !files) return;
    const generation = exportGeneration.current;
    setSavingExport(true); setError(null); setNotice(null);
    try {
      const result = await files.saveAs({ suggestedName: exported.filename, mimeType: exported.mime, data: exported.text });
      if (generation === exportGeneration.current && result.status === "saved") setNotice("Export saved.");
    } catch (reason) {
      if (generation === exportGeneration.current) setError(`Could not save the export: ${message(reason)}`);
    } finally { setSavingExport(false); }
  }
  const tabs = ["Members", "Tasks", "Decisions and checks", "Changes", "Timeline"];
  return <><header className="ba-det-h"><p className="ba-det-top"><span className={`ba-out ba-out-${row.outcome ?? "unknown"}`}>{outcome(row)}</span> · {row.itemLabel} {location(row)} · {row.id}</p><h2>{row.itemTitle || row.title}</h2><p className="ba-meta">{[row.team, detail.lead && [detail.lead.agent, detail.lead.model].filter(Boolean).join(" / "), row.mode, `${date(row.createdAt)} → ${date(row.endedAt ?? row.createdAt)} · ${duration(row)}`, row.rounds && `rounds ${row.round} of ${row.rounds}`].filter(Boolean).join(" · ")}</p>
    <div className="ba-actions"><button className="btn sm" onClick={() => void openReport()}>Open full report</button><button className="btn sm" disabled={draftBusy} onClick={() => void prepareDraft()}>Draft follow-up</button><button className="btn sm" disabled={!detail.reopen.ok || followingUp} onClick={() => { setReopenError(null); setConfirmation("reopen"); }}>Reopen item</button><span ref={exportControl}><button className="btn sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Export ▾</button>{menu && <span role="menu" className="ba-menu"><button role="menuitem" onClick={() => void exportRun("markdown")}>Markdown summary</button><button role="menuitem" onClick={() => void exportRun("json")}>JSON (whole run)</button></span>}</span></div>
    <button type="button" className="btn sm primary ba-follow" disabled={!detail.followUp.ok || followingUp || reopening} onClick={() => { setError(null); setConfirmation("follow-up"); }}>Follow-up run</button>
    {row.followUpOf && <button type="button" className="btn sm ghost" onClick={() => select(row.followUpOf!)}>Original run · {row.followUpOf}</button>}
    {!detail.followUp.ok && (detail.reopen.ok || detail.reopen.reason !== detail.followUp.reason) && <p className="ba-why">Follow-up run: {archiveReason[detail.followUp.reason]}</p>}
    {!detail.reopen.ok && <p className="ba-why">Reopen item: {archiveReason[detail.reopen.reason]}</p>}
    {openLive && <button type="button" className="btn sm ghost ba-link" onClick={openLive}>Open its live run →</button>}
    {error && confirmation !== "follow-up" && <p className="ba-alert" role="alert">{error}</p>}{notice && <p className="ba-notice" role="status">{notice}</p>}</header>
    {confirmation === "follow-up" && <div className="ba-confirm" role="alertdialog" aria-labelledby="ba-follow-up-title" onKeyDown={event => { if (event.key === "Escape" && !followingUp) { event.stopPropagation(); setError(null); setConfirmation(null); } }}>
      <h3 id="ba-follow-up-title">Start a follow-up run?</h3>
      <p>Open a lead from {row.team} to follow up on {row.title}. Members will not start until you confirm the brief.</p>
      {error && <p className="ba-alert" role="alert">{error}</p>}
      <button type="button" className="btn sm" disabled={followingUp} onClick={() => { setError(null); setConfirmation(null); }}>Cancel</button>
      <button type="button" className="btn sm primary" ref={confirmButton} disabled={followingUp || !detail.followUp.ok} onClick={() => void startFollowUp()}>Start follow-up</button>
    </div>}
    {confirmation === "reopen" && <div className="ba-confirm" role="alertdialog" aria-labelledby="ba-reopen-title" onKeyDown={event => { if (event.key === "Escape" && !reopening) { event.stopPropagation(); setConfirmation(null); } }}>
      <h3 id="ba-reopen-title">Reopen {row.itemLabel || "item"}?</h3>
      <p>It goes back to the Inbox with this run's closing note (up to {REOPEN_NOTE_MAX} characters).</p>
      <blockquote>{trimReopenNote(detail.closing.text)}</blockquote>
      {reopenError && <p className="ba-alert" role="alert">{reopenError}</p>}
      <button type="button" className="btn sm" disabled={reopening} onClick={() => setConfirmation(null)}>Cancel</button>
      <button type="button" className="btn sm primary" ref={confirmButton} disabled={reopening || !detail.reopen.ok} onClick={() => void reopenItem()}>Reopen item</button>
    </div>}
    {draft !== null && <section className="ba-export"><h3>Follow-up draft</h3><p>This draft does not start a run or link one to the original. Copy it to a new run and review it before confirming.</p><textarea className="textarea" aria-label="Follow-up draft" readOnly value={draft} onFocus={event => event.currentTarget.select()} /></section>}
    {exported && <section className="ba-export"><h3>Export: {exported.filename}</h3>
      {orca().files ? <button type="button" className="btn sm" disabled={savingExport} onClick={() => void saveExport()}>Save file</button> : <p>Copy the exported text and save it as a file.</p>}
      <button type="button" className="btn sm" onClick={() => void copyExport()}>Copy</button><textarea className="textarea" aria-label="Exported text" readOnly value={exported.text} onFocus={event => event.currentTarget.select()} /></section>}
    <section><h3>What happened</h3><div className="ba-close"><p>{detail.closing.text}</p><small>{detail.closing.source === "lead" ? "Closing note by the team lead" : "Recorded by the plugin"}</small></div></section>
    {detail.problems.filter(problem => problem.part === "item").map((problem, index) => <p key={index}>Could not load item: {problem.message}</p>)}
    {row.itemId && (detail.journey.length > 1 || detail.now || openActivity) && <section><h3>Journey of {row.itemLabel} {row.itemTitle}</h3>
      {openActivity && <button type="button" className="btn sm ghost ba-link" onClick={openActivity}>Activity for this item →</button>}
      {detail.journey.map(run => <button className="ba-jbtn" key={run.id} onClick={() => select(run.id)} aria-current={run.id === row.id ? "true" : undefined}>{location(run)} · {date(run.endedAt ?? run.createdAt)} · {outcome(run)}</button>)}{detail.now && <p className="ba-jnext">Now: {detail.now.kind}{detail.now.stage ? ` · ${detail.now.stage}` : ""}</p>}
    </section>}
    <section><h3>Brief against result</h3>{!detail.hasBrief ? <p className="ba-none">This run had no brief.</p> : <ul className="ba-criteria">{detail.criteria.map(item => <li key={item.index}><span className={`ba-tick ${item.verdict ? item.verdict.met === null ? "mid" : item.verdict.met ? "ok" : "bad" : ""}`} aria-label={item.verdict ? item.verdict.met === null ? "Not checked" : item.verdict.met ? "Met" : "Not met" : "No verdict recorded"}>{item.verdict ? item.verdict.met === null ? "?" : item.verdict.met ? "✓" : "✕" : "•"}</span> {item.text} {item.verdict?.evidence}</li>)}</ul>}</section>
    <div role="tablist" className="ba-tabs" onKeyDown={event => { const index = tabs.indexOf(tab); const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1; if (next >= 0) { event.preventDefault(); setTab(tabs[next]); (event.currentTarget.children[next] as HTMLElement).focus(); } }}>{tabs.map(name => <button key={name} role="tab" aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>{name}</button>)}</div>
    <div role="tabpanel" className="ba-panel">{detail.problems.filter(problem => (tab === "Decisions and checks" || tab === "Timeline") && problem.part === "events").map(problem => <p key={problem.part}>Could not load {problem.part}: {problem.message}</p>)}
      {tab === "Members" && detail.members.map((member, index) => <p key={index}><b>{member.role}</b> · {[member.agent, member.model, member.state, member.result].filter(Boolean).join(" · ")}</p>)}
      {tab === "Tasks" && detail.tasks.map(task => <p key={task.id}><b>{task.id} {task.title}</b> · {[task.state, task.owner, task.result, task.sentBack && "sent back"].filter(Boolean).join(" · ")}</p>)}
      {tab === "Decisions and checks" && detail.decisions.map((decision, index) => <p key={index}>{date(decision.at)} · {decision.text} · {decision.result} · by {decision.by}</p>)}
      {tab === "Changes" && (detail.changes.length ? detail.changes.map(path => <p key={path}>{path}</p>) : <p className="ba-none">No files changed.</p>)}
      {tab === "Timeline" && <>{detail.timeline.map((entry, index) => <p key={index}>{date(entry.at)} · {entry.text}</p>)}<button className="btn sm" onClick={() => void openReport()}>Open full report</button></>}
    </div></>;
}
