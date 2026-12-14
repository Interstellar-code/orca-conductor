import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ArchiveAction, ArchiveDetail, ArchivePage, ArchiveQuery, ArchiveRow, BoardTab, ItemNow } from "../../../shared/board-views";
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

const outcomeOptions = ["done", "partial", "failed", "cancelled", "unknown"] as const;
const nowLabel: Record<ItemNow["kind"], string> = {
  inbox: "In the Inbox", live: "In a live run", moved: "Moved on from this run",
  shipped: "Shipped", ended: "Ended", gone: "Item no longer available",
};

function Outcome({ row }: { row: ArchiveRow }) {
  return <span className={`ba-out ba-out-${row.outcome ?? "unknown"}`} title={row.outcome === "partial" ? "A task did not finish." : undefined}>{outcome(row)}</span>;
}

function RunLocation({ row }: { row: ArchiveRow }) {
  if (!row.workstream && !row.stage) return null;
  return <span className="ba-location">{row.workstream && <><i aria-hidden="true" style={{ backgroundColor: row.workstream.color || undefined }} />{row.workstream.name}</>}{row.stage && <>{row.workstream && " › "}{row.stage}</>}</span>;
}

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
  const [outcomes, setOutcomes] = useState<(typeof outcomeOptions)[number][]>([]);
  const [range, setRange] = useState("30");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [group, setGroup] = useState(false);
  const [pageState, setPage] = useState<{ page: ArchivePage; query: Query } | null>(null);
  const page = pageState?.page;
  // Back restores the last selection; an explicit run link clears that snapshot in the shell.
  const routeRun = !restored && route.tab === "archive" ? route.run : undefined;
  const [selected, setSelected] = useState<string | null>(restored ?? routeRun ?? null);
  const pinnedRun = useRef<string | null>(restored ?? routeRun ?? null);
  const [detailResult, setDetail] = useState<{ runId: string; value: ArchiveDetail } | null>(null);
  const detail = detailResult?.runId === selected ? detailResult.value : null;
  const itemId = detail?.row.itemId;
  const liveRun = detail?.now?.runId;
  const openActivity = itemId && hasTab("activity") ? () => go({ tab: "activity", item: itemId }, { from: "archive" }) : undefined;
  const openLive = liveRun && hasTab("runs") ? () => go({ tab: "runs", run: liveRun }, { from: "archive" }) : undefined;
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [detailReload, setDetailReload] = useState(0);
  const [actionNotice, setActionNotice] = useState<{ runId: string; text: string } | null>(null);
  const [narrowDetail, setNarrowDetail] = useState(!!selected);
  const backButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restoreListFocus = useRef(false);
  const generation = useRef(0);
  const loaded = useRef(50);
  const filters = useMemo<Query>(() => ({
    ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }),
    q: debouncedSearch || undefined, workstream: workstream || undefined, team: team || undefined,
    outcome: outcomes.length ? outcomes : undefined, sort,
  }), [scopeKey, debouncedSearch, workstream, team, outcomes, sort]);
  // One cutoff per refresh, including all of its continuation requests.
  const query = useMemo(() => ({
    ...filters, endedAfter: range === "any" ? undefined : new Date(Date.now() - Number(range) * 86400000).toISOString(),
  }), [filters, range, reload, refreshKey]);
  const stale = pageState?.query !== query || search !== debouncedSearch;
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
  useEffect(() => { loaded.current = 50; }, [filters, range]);
  useEffect(() => {
    const id = ++generation.current;
    if (!scopeKey) { setPage(null); setLoading(false); return; }
    setLoading(true); setError(null); setNextError(null); setMore(false);
    const count = loaded.current;
    const readLoaded = async () => {
      let result = await call("archiveRuns", { ...query, limit: Math.min(count, 200) });
      while (id === generation.current && result.nextCursor && result.rows.length < count) {
        const next = await call("archiveRuns", { ...query, limit: Math.min(count - result.rows.length, 200), cursor: result.nextCursor });
        result = { ...next, rows: [...result.rows, ...next.rows] };
      }
      return result;
    };
    readLoaded().then(result => {
      if (id !== generation.current) return;
      setPage({ page: result, query });
      setSelected(previous => pinnedRun.current ?? (previous && result.rows.some(row => row.id === previous) ? previous : result.rows[0]?.id ?? null));
    }, reason => { if (id === generation.current) setError(message(reason)); }).finally(() => { if (id === generation.current) setLoading(false); });
    return () => { generation.current++; };
  }, [query, scopeKey]);
  useEffect(() => {
    if (!routeRun) return;
    pinnedRun.current = routeRun;
    setSearch(""); setDebouncedSearch(""); setWorkstream(""); setTeam(""); setOutcomes([]); setRange("any");
    setSelected(routeRun); setNarrowDetail(true);
  }, [routeRun]);
  useEffect(() => {
    if (narrowDetail) backButton.current?.focus();
    else if (restoreListFocus.current) {
      restoreListFocus.current = false;
      list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }, [narrowDetail]);
  useEffect(() => {
    let active = true;
    setDetailError(null);
    if (selected && scopeKey) call("archiveDetail", { runId: selected, ...(scopeKey === "*" ? { allProjects: true } : { projectId: scopeKey }) }).then(result => {
      if (!active) return;
      if (result) setDetail({ runId: selected, value: result });
      else { setDetail(null); setDetailError("Run not found."); }
    }, reason => { if (active) setDetailError(message(reason)); });
    return () => { active = false; };
  }, [selected, detailReload, reload, refreshKey, scopeKey]);
  const select = (id: string) => {
    pinnedRun.current = id;
    setActionNotice(null);
    setSelected(id);
    setNarrowDetail(true);
    setViewState({ scopeKey, selected: id });
  };
  function reveal(id: string) {
    if (!page?.rows.some(row => row.id === id)) {
      setSearch(""); setDebouncedSearch(""); setWorkstream(""); setTeam(""); setOutcomes([]); setRange("any");
    }
    select(id);
  }
  async function loadMore() {
    if (!page?.nextCursor || loading || stale || more) return;
    setMore(true); setNextError(null);
    const id = generation.current;
    try {
      const next = await call("archiveRuns", { ...query, limit: 50, cursor: page.nextCursor });
      if (id === generation.current) {
        setPage({ page: { ...next, rows: [...page.rows, ...next.rows] }, query });
        loaded.current = page.rows.length + next.rows.length;
      }
    } catch (reason) { if (id === generation.current) setNextError(message(reason)); }
    finally { if (id === generation.current) setMore(false); }
  }
  const groups = new Map<string, ArchiveRow[]>();
  for (const row of page?.rows ?? []) {
    const key = group && row.itemId ? row.itemId : `run:${row.id}`;
    const rows = groups.get(key);
    if (rows) rows.push(row);
    else groups.set(key, [row]);
  }
  if (!scopeKey) return <p>{t("app.noFocusedProject")}</p>;
  const disablePaging = loading || stale || more;
  const hasRuns = page && (page.facets.none > 0 || page.facets.workstreams.length > 0);
  const related = detail && !stale && !page?.rows.some(row => row.id === detail.row.id) ? detail.row : null;
  const projectId = detail?.row.projectId;
  const workstreamId = detail?.row.workstream?.id;
  const block = detail?.row.stageId;
  const teamFile = detail?.teamFile;
  const openStage = projectId && workstreamId && block && hasTab("workstreams")
    ? () => go({ tab: "workstreams", projectId, workstream: workstreamId, block }, { from: "archive" }) : undefined;
  const openTeam = projectId && teamFile && hasTab("teams")
    ? () => go({ tab: "teams", projectId, team: teamFile }, { from: "archive" }) : undefined;
  function rowButton(row: ArchiveRow, grouped = false) {
    return <button className="ba-row" type="button" key={row.id} aria-pressed={selected === row.id} onClick={() => select(row.id)}>
      <span className="ba-row-top"><Outcome row={row} /><span className="ba-when">{date(row.endedAt ?? row.createdAt)} · {duration(row)}</span></span>
      <b>{grouped ? row.stage || row.title : row.itemTitle || row.title}</b>
      <span className="ba-sub">{!grouped && row.itemLabel && <span>{row.itemLabel}</span>}{!grouped && <RunLocation row={row} />}{row.team && <span>{row.team}</span>}
        {row.tasks.total > 0 && <span>tasks {row.tasks.done}/{row.tasks.total}</span>}
        {row.mode === "team" && row.rounds > 0 && <span>review rounds {row.round} of {row.rounds}</span>}</span>
    </button>;
  }
  return <section className={`ba-layout ${narrowDetail ? "ba-show-detail" : ""}`}>
    <header className="ba-heading">
      <div><h2>Archive</h2><p>Ended runs. The newest also show in Runs for a day.</p></div>
      {scopeKey !== "*" && hasTab("settings") && <button type="button" className="btn sm ghost ba-link" onClick={() => go({ tab: "settings", section: "archive" }, { from: "archive" })}>Retention →</button>}
      <input className="input ba-search" aria-label="Search the archive by item, title, team, stage or notes" placeholder="Search item, title, team, stage, notes…" value={search} onChange={event => { pinnedRun.current = null; setSearch(event.target.value); }} />
    </header>
    <div className="ba-filters">
      <label>Workstream <select className="select" value={workstream} onChange={event => { pinnedRun.current = null; setWorkstream(event.target.value); }}><option value="">All</option><option value="none">None ({page?.facets.none ?? 0})</option>{page?.facets.workstreams.map(option => <option key={option.id} value={option.id}>{option.name} ({option.count})</option>)}</select></label>
      <label>Team <select className="select" value={team} onChange={event => { pinnedRun.current = null; setTeam(event.target.value); }}><option value="">All</option>{page?.facets.teams.map(option => <option key={option.title}>{option.title}</option>)}</select></label>
      <label>Ended <select className="select" value={range} onChange={event => { pinnedRun.current = null; setRange(event.target.value); }}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="any">Any time</option></select></label>
      <label>Sort <select className="select" value={sort} onChange={event => { pinnedRun.current = null; setSort(event.target.value as typeof sort); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
      <div role="group" className="ba-outcomes" aria-label="Outcomes">{outcomeOptions.filter(value => value !== "unknown" || outcomes.includes(value) || page?.facets.unknown).map(value => <button key={value} type="button" className={`chip${outcomes.includes(value) ? " on" : ""}`} aria-pressed={outcomes.includes(value)} onClick={() => {
        pinnedRun.current = null;
        setOutcomes(old => old.includes(value) ? old.filter(item => item !== value) : [...old, value]);
      }}>{value === "unknown" ? "Unknown" : t(`runEnd.outcome.${value}`)}</button>)}</div>
      <label className="ba-group"><input type="checkbox" checked={group} onChange={event => setGroup(event.target.checked)} /> Group by work item</label>
    </div>
    <div className="ba-list" ref={list} aria-busy={loading || more}>
      {loading && <p className="small muted" role="status">Loading archive…</p>}
      {error && <p className="ba-alert" role="alert">Could not load archive: {error} <button className="btn sm" onClick={() => setReload(value => value + 1)}>Retry</button></p>}
      <div className="ba-scroll">
        {related && <div className="ba-group-rows"><h3>Opened run</h3>{rowButton(related)}</div>}
        {page && !stale && !page.rows.length && !loading && <p className="ba-none">{hasRuns ? "No ended run matches. Clear the search or a filter, or pick a longer range." : "No ended runs yet."}</p>}
        {[...groups].map(([key, rows]) => {
          const grouped = group && !!rows[0].itemId;
          return <div className="ba-group-rows" key={key}>{grouped && <h3>{rows[0].itemLabel} {rows[0].itemTitle || rows[0].title} · {rows[0].itemRuns} runs</h3>}
            {rows.map(row => rowButton(row, grouped))}</div>;
        })}
      </div>
      {page && <footer className="ba-list-footer"><p className="ba-count">Showing {page.rows.length} of {page.total} ended runs</p>
        {page.nextCursor && <button className="btn sm" disabled={disablePaging} onClick={() => void loadMore()}>Load more runs</button>}
        {nextError && <p className="ba-alert" role="alert">Could not load more runs: {nextError} <button className="btn sm" disabled={disablePaging} onClick={() => void loadMore()}>Retry</button></p>}
      </footer>}
    </div>
    <div className="ba-detail">
      <button ref={backButton} className="btn sm ghost ba-back" onClick={() => { restoreListFocus.current = true; setNarrowDetail(false); }}>← Back to list</button>
      {actionNotice?.runId === selected && <p className="ba-notice" role="status">{actionNotice.text}</p>}
      {selected && !detail && !detailError && <p className="small muted" role="status">Loading run…</p>}
      {detailError && <p className="ba-alert" role="alert">Could not load run: {detailError} <button className="btn sm" onClick={() => setDetailReload(value => value + 1)}>Retry</button></p>}
      {detail && <ArchiveDetailPane key={detail.row.id} detail={detail} select={reveal} scopeKey={scopeKey} openActivity={openActivity} openLive={openLive} openStage={openStage} openTeam={openTeam}
        onAction={(text) => { setActionNotice({ runId: detail.row.id, text }); setReload(value => value + 1); }} />}
    </div>
  </section>;
}

function ArchiveDetailPane({ detail, select, scopeKey, openActivity, openLive, openStage, openTeam, onAction }: {
  detail: ArchiveDetail; select(id: string): void; scopeKey: string; openActivity?: () => void; openLive?: () => void;
  openStage?: () => void; openTeam?: () => void; onAction(notice: string): void;
}) {
  const [tab, setTab] = useState("Members");
  const tabId = useId();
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
    exportControl.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    document.addEventListener("mousedown", dismiss);
    return () => document.removeEventListener("mousedown", dismiss);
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
    exportControl.current?.querySelector<HTMLButtonElement>("button")?.focus();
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
  const tabs = [
    { name: "Members", count: detail.members.length },
    { name: "Tasks", count: detail.tasks.length },
    { name: "Decisions and checks", count: detail.decisions.length },
    { name: "Changes", count: detail.changes.length },
    { name: "Timeline", count: detail.timeline.length },
  ];
  const tabIndex = tabs.findIndex(({ name }) => name === tab);
  const now = detail.now;
  const nowStage = now?.stage && ((row.workstream?.id === now.workstream && row.stageId === now.stage ? row.stage
    : detail.journey.find(visit => visit.workstream?.id === now.workstream && visit.stageId === now.stage)?.stage) ?? now.stage);
  return <><header className="ba-det-h"><div className="ba-det-top"><Outcome row={row} />{row.itemLabel && <span>{row.itemLabel}</span>}{openStage ? <button className="btn sm ghost ba-link" onClick={openStage}><RunLocation row={row} /> →</button> : <RunLocation row={row} />}<span>{row.id}</span></div>
    <h2>{row.itemTitle || row.title}</h2>
    <div className="ba-det-top">{openTeam ? <button className="btn sm ghost ba-link" onClick={openTeam}>{row.team ?? "Team"} →</button> : row.team}
      <p className="ba-meta">{[detail.lead && [detail.lead.agent, detail.lead.model].filter(Boolean).join(" / "), row.mode, `${date(row.createdAt)} → ${date(row.endedAt ?? row.createdAt)} · ${duration(row)}`, row.rounds && `rounds ${row.round} of ${row.rounds}`].filter(Boolean).join(" · ")}</p></div>
    <div className="ba-actions"><button className="btn sm" onClick={() => void openReport()}>Open full report</button><button className="btn sm" disabled={draftBusy} onClick={() => void prepareDraft()}>Draft follow-up</button><button className="btn sm" disabled={!detail.reopen.ok || followingUp || reopening} onClick={() => { setReopenError(null); setConfirmation("reopen"); }}>Reopen item</button><span ref={exportControl} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false); }} onKeyDown={event => {
      if (!menu) return;
      if (event.key === "Escape") { event.stopPropagation(); setMenu(false); exportControl.current?.querySelector<HTMLButtonElement>("button")?.focus(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
        const at = items.findIndex(item => item === event.target);
        items[(at + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length]?.focus();
      }
    }}><button className="btn sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Export ▾</button>{menu && <span role="menu" className="ba-menu" aria-label="Export"><button role="menuitem" onClick={() => void exportRun("markdown")}>Markdown summary</button><button role="menuitem" onClick={() => void exportRun("json")}>JSON (whole run)</button></span>}</span>
      <button type="button" className="btn sm primary" disabled={!detail.followUp.ok || followingUp || reopening} onClick={() => { setError(null); setConfirmation("follow-up"); }}>Follow-up run</button>
    </div>
    {(row.followUpOf || openLive) && <div className="ba-actions">
      {row.followUpOf && <button type="button" className="btn sm ghost ba-link" onClick={() => select(row.followUpOf!)}>Original run · {row.followUpOf}</button>}
      {openLive && <button type="button" className="btn sm ghost ba-link" onClick={openLive}>Open its live run →</button>}
    </div>}
    {!detail.followUp.ok && (detail.reopen.ok || detail.reopen.reason !== detail.followUp.reason) && <p className="ba-why">Follow-up run: {archiveReason[detail.followUp.reason]}</p>}
    {!detail.reopen.ok && <p className="ba-why">Reopen item: {archiveReason[detail.reopen.reason]}</p>}
    {error && confirmation !== "follow-up" && <p className="ba-alert" role="alert">{error}</p>}{notice && <p className="ba-notice" role="status">{notice}</p>}</header>
    <div className="ba-scroll ba-body">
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
    {detail.problems.filter(problem => problem.part === "journey").map(problem => <p className="ba-alert" key={problem.part}>Could not load journey: {problem.message}</p>)}
    {row.itemId && (detail.journey.length > 1 || detail.now || openActivity) && <section><h3>Journey of {row.itemLabel} {row.itemTitle || row.title}</h3>
      {openActivity && <button type="button" className="btn sm ghost ba-link" onClick={openActivity}>Activity for this item →</button>}
      {detail.journey.map(run => <button className="ba-jbtn" key={run.id} onClick={() => select(run.id)} aria-current={run.id === row.id ? "true" : undefined}><Outcome row={run} /><strong>{run.stage || run.title}</strong><span className="ba-when">{date(run.endedAt ?? run.createdAt)}</span></button>)}
      {now && <p className="ba-jnext">Now: {now.status === "waiting" ? "Waiting" : now.status === "needs" ? "Needs input" : nowLabel[now.kind]}{nowStage ? ` · ${nowStage}` : ""}</p>}
    </section>}
    <section><h3>Brief against result</h3>{!detail.hasBrief ? <p className="ba-none">This run had no brief.</p> : <ul className="ba-criteria">{detail.criteria.map(item => <li key={item.index}><span role="img" className={`ba-tick ${item.verdict ? item.verdict.met === null ? "mid" : item.verdict.met ? "ok" : "bad" : ""}`} aria-label={item.verdict ? item.verdict.met === null ? "Not checked" : item.verdict.met ? "Met" : "Not met" : "No verdict recorded"}>{item.verdict ? item.verdict.met === null ? "?" : item.verdict.met ? "✓" : "✕" : "•"}</span> <span>{item.text}{item.verdict?.evidence && <small>{item.verdict.evidence}</small>}</span></li>)}</ul>}</section>
    <div role="tablist" aria-label="Run details" className="ba-tabs" onKeyDown={event => {
      const next = event.key === "ArrowRight" ? (tabIndex + 1) % tabs.length : event.key === "ArrowLeft" ? (tabIndex + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); setTab(tabs[next].name); (event.currentTarget.children[next] as HTMLElement).focus(); }
    }}>{tabs.map(({ name, count }, index) => <button key={name} id={`${tabId}-${index}`} role="tab" aria-controls={`${tabId}-panel`} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>{name} <span aria-hidden="true">{count}</span></button>)}</div>
    <div role="tabpanel" tabIndex={0} id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tabIndex}`} className="ba-panel">{detail.problems.filter(problem => (tab === "Decisions and checks" || tab === "Timeline") && problem.part === "events").map(problem => <p key={problem.part}>Could not load {problem.part}: {problem.message}</p>)}
      {tab === "Members" && !detail.members.length && <p className="ba-none">No members recorded.</p>}
      {tab === "Tasks" && !detail.tasks.length && <p className="ba-none">No tasks recorded.</p>}
      {tab === "Decisions and checks" && !detail.decisions.length && !detail.problems.some(problem => problem.part === "events") && <p className="ba-none">No decisions or checks recorded.</p>}
      {tab === "Members" && detail.members.map((member, index) => <p key={index}><b>{member.role}</b> · {[member.agent, member.model, member.state, member.result].filter(Boolean).join(" · ")}</p>)}
      {tab === "Tasks" && detail.tasks.map(task => <p key={task.id}><b>{task.id} {task.title}</b> · {[task.state, task.owner, task.result, task.sentBack && "sent back"].filter(Boolean).join(" · ")}</p>)}
      {tab === "Decisions and checks" && detail.decisions.map((decision, index) => <p key={index}><b>{decision.text}</b> <span className="badge">{decision.result}</span><small>{date(decision.at)} · by {decision.by}</small></p>)}
      {tab === "Changes" && (detail.changes.length ? detail.changes.map(path => <p key={path}>{path}</p>) : <p className="ba-none">No files changed.</p>)}
      {tab === "Timeline" && <>{detail.timeline.map((entry, index) => <p key={index}>{date(entry.at)} · {entry.text}</p>)}<button className="btn sm" onClick={() => void openReport()}>Open full report</button></>}
    </div></div></>;
}
