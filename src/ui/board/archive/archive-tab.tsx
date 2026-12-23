import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ArchiveAction, ArchiveDetail, ArchivePage, ArchiveQuery, ArchiveRow, BoardTab, ItemNow } from "../../../shared/board-views";
import type { Run } from "../../../shared/collab";
import { toJson } from "../../../shared/json";
import { REOPEN_NOTE_MAX, trimReopenNote } from "../../../shared/work-items";
import { checkRowParts, deletedNote } from "../../evidence/model";
import { EvidenceRows } from "../../evidence/strip";
import { t } from "../../i18n";
import { AgentAvatar, Badge, Chip, Icon, Switch } from "../../kit";
import "../activity/activity.css";
import { call, onChanged, orca } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { followUpDraft } from "./follow-up-draft";
import { ClosingNote, InlineNote, Note, withoutRepeatedTitle } from "./note";
import "./archive.css";

type Query = ArchiveQuery & { allProjects?: boolean };
const request = <T,>(name: string, input: unknown): Promise<T> => orca().plugin.request(`api.${name}`, toJson(input));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const dayFormat = { month: "short", day: "numeric" } as const;
const timeFormat = { hour: "2-digit", minute: "2-digit" } as const;
const day = (value: string) => new Date(value).toLocaleDateString(undefined, dayFormat);
const time = (value: string) => new Date(value).toLocaleTimeString(undefined, timeFormat);
const date = (value: string) => new Date(value).toLocaleString(undefined, { ...dayFormat, ...timeFormat });
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
const duration = (row: ArchiveRow) => {
  const minutes = Math.max(0, Math.floor((Date.parse(row.endedAt ?? row.createdAt) - Date.parse(row.createdAt)) / 60000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};
const outcome = (row: ArchiveRow) => row.outcome ? t(`runEnd.outcome.${row.outcome}`) : "Unknown";

const outcomeOptions = ["done", "partial", "failed", "cancelled", "unknown"] as const;
const outcomeColor = { done: "var(--ok)", partial: "var(--warn)", failed: "var(--bad)", cancelled: "var(--muted-fg)", unknown: "var(--muted-fg)" };
const stateColor: Record<string, string> = {
  done: "var(--ok)", approved: "var(--ok)", pass: "var(--ok)", passed: "var(--ok)", failed: "var(--bad)", fail: "var(--bad)",
  dropped: "var(--warn)", attention: "var(--warn)", "sent back": "var(--warn)", escalated: "var(--warn)", warned: "var(--warn)",
};
const nowLabel: Record<ItemNow["kind"], string> = {
  inbox: "In the Inbox", live: "In a live run", moved: "Moved on from this run",
  shipped: "Shipped", ended: "Ended", gone: "Item no longer available",
};

function Outcome({ row }: { row: ArchiveRow }) {
  return <span className={`ba-out ba-out-${row.outcome ?? "unknown"}`} title={row.outcome === "partial" ? "A task did not finish." : undefined}>{outcome(row)}</span>;
}

function ArchiveEmpty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="activity-empty"><strong>{title}</strong>{children}</div>;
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
  }, [narrowDetail]);
  useEffect(() => {
    if (narrowDetail || !restoreListFocus.current) return;
    if (document.activeElement !== document.body && document.activeElement !== backButton.current) {
      restoreListFocus.current = false;
      return;
    }
    const row = list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (row) {
      restoreListFocus.current = false;
      row.focus();
    }
  }, [narrowDetail, page, detail, stale, selected]);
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
  const clearFilters = () => {
    pinnedRun.current = null;
    setSearch(""); setDebouncedSearch(""); setWorkstream(""); setTeam(""); setRange("30"); setSort("newest"); setOutcomes([]);
  };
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
      <span className="ba-row-top"><Outcome row={row} /><b title={grouped ? row.stage || row.title : row.itemTitle || row.title}><InlineNote text={grouped ? row.stage || row.title : row.itemTitle || row.title} /></b><span className="ba-when">{date(row.endedAt ?? row.createdAt)}</span></span>
      <span className="ba-sub">{!grouped && row.itemLabel && <span className="ba-mono">{row.itemLabel}</span>}{!grouped && <RunLocation row={row} />}{row.team && <span className="ba-mono">{row.team}</span>}
        <span>{duration(row)}</span>
        {row.tasks.total > 0 && <span>tasks {row.tasks.done}/{row.tasks.total}</span>}
        {row.mode === "team" && row.rounds > 0 && <span>review rounds {row.round} of {row.rounds}</span>}</span>
    </button>;
  }
  return <section className={`ba-layout ${narrowDetail ? "ba-show-detail" : ""}`}>
    <header className="ba-heading">
      <div><h2>Archive</h2><p>Ended runs. The newest also show in Runs for a day.{" "}
        {scopeKey !== "*" && hasTab("settings") && <button type="button" className="ba-link" onClick={() => go({ tab: "settings", section: "archive" }, { from: "archive" })}>Retention →</button>}
      </p></div>
      <input className="input ba-search" aria-label="Search the archive by item, title, team, stage or notes" placeholder="Search item, title, team, stage, notes…" value={search} onChange={event => { pinnedRun.current = null; setSearch(event.target.value); }} />
    </header>
    <div className="ba-filters">
      <select aria-label="Workstream" className="select" value={workstream} onChange={event => { pinnedRun.current = null; setWorkstream(event.target.value); }}><option value="">Workstream: All</option><option value="none">Workstream: None ({page?.facets.none ?? 0})</option>{page?.facets.workstreams.map(option => <option key={option.id} value={option.id}>Workstream: {option.name} ({option.count})</option>)}</select>
      <select aria-label="Team" className="select" value={team} onChange={event => { pinnedRun.current = null; setTeam(event.target.value); }}><option value="">Team: All</option>{page?.facets.teams.map(option => <option key={option.title} value={option.title}>Team: {option.title}</option>)}</select>
      <select aria-label="Ended" className="select" value={range} onChange={event => { pinnedRun.current = null; setRange(event.target.value); }}><option value="7">Ended: Last 7 days</option><option value="30">Ended: Last 30 days</option><option value="90">Ended: Last 90 days</option><option value="any">Ended: Any time</option></select>
      <select aria-label="Sort" className="select" value={sort} onChange={event => { pinnedRun.current = null; setSort(event.target.value as typeof sort); }}><option value="newest">Sort: Newest first</option><option value="oldest">Sort: Oldest first</option></select>
      <div role="group" className="ba-outcomes" aria-label="Outcomes">{outcomeOptions.filter(value => value !== "unknown" || outcomes.includes(value) || page?.facets.unknown).map(value => <Chip key={value} color={outcomeColor[value]} on={outcomes.includes(value)} pressed={outcomes.includes(value)} onClick={() => {
        pinnedRun.current = null;
        setOutcomes(old => old.includes(value) ? old.filter(item => item !== value) : [...old, value]);
      }}>{value === "unknown" ? "Unknown" : t(`runEnd.outcome.${value}`)}</Chip>)}</div>
      <div className="ba-group">Group by work item <Switch label="Group by work item" checked={group} onChange={setGroup} /></div>
    </div>
    <p className="ba-hint">Partly done: a task did not finish.</p>
    <div className="ba-list" ref={list} aria-busy={loading || more}>
      {loading && <p className="small muted" role="status">Loading archive…</p>}
      {error && <p className="ba-alert" role="alert">Could not load archive: {error} <button className="btn sm" onClick={() => setReload(value => value + 1)}>Retry</button></p>}
      <div className="ba-scroll">
        {related && <div className="ba-group-rows"><h3>Opened run</h3>{rowButton(related)}</div>}
        {page && !stale && !page.rows.length && !loading && (hasRuns
          ? <ArchiveEmpty title="No run matches"><span>Try a different search or filter.</span><div><button className="btn sm" onClick={clearFilters}>Clear filters</button></div></ArchiveEmpty>
          : <ArchiveEmpty title="No ended runs yet"><span>A run moves here when it ends.</span></ArchiveEmpty>)}
        {[...groups].map(([key, rows]) => {
          const grouped = group && !!rows[0].itemId;
          return <div className="ba-group-rows" key={key}>{grouped && <h3>{rows[0].itemLabel} <InlineNote text={rows[0].itemTitle || rows[0].title} /> · {rows[0].itemRuns} runs</h3>}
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
        retryDetail={() => setDetailReload(value => value + 1)}
        onAction={(text) => { setActionNotice({ runId: detail.row.id, text }); setReload(value => value + 1); }} />}
    </div>
  </section>;
}

function ArchiveDetailPane({ detail, select, scopeKey, openActivity, openLive, openStage, openTeam, onAction, retryDetail }: {
  retryDetail(): void;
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
  const { evidence } = detail;
  const [revealing, setRevealing] = useState(false);
  const revealWhy = evidence?.problem || (evidence && deletedNote(evidence)) || (!evidence?.checks.some(check => check.total || check.recording)
    ? t("board.evidence.noneKept") : !evidence.canReveal ? t("board.evidence.revealUnavailable") : null);
  async function exportRun(format: "markdown" | "json" | "folder") {
    if (format === "folder" && (revealWhy || revealing)) return;
    const generation = ++exportGeneration.current;
    setError(null); setNotice(null); setExported(null); setMenu(false);
    exportControl.current?.querySelector<HTMLButtonElement>("button")?.focus();
    try {
      if (format === "folder") {
        setRevealing(true);
        try {
          const result = await call("evidenceReveal", { runId: row.id });
          if (generation !== exportGeneration.current) return;
          if (result.ok) setNotice(t("board.evidence.revealed", { runId: row.id }));
          else setError(result.error);
        } finally { setRevealing(false); }
        return;
      }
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
    { name: "Decisions and checks", count: detail.decisions.length + (evidence?.checks.length ?? 0) },
    { name: "Changes", count: detail.changes.length },
    { name: "Timeline", count: detail.timeline.length },
  ];
  const tabIndex = tabs.findIndex(({ name }) => name === tab);
  const now = detail.now;
  const nowStage = now?.stage && ((row.workstream?.id === now.workstream && row.stageId === now.stage ? row.stage
    : detail.journey.find(visit => visit.workstream?.id === now.workstream && visit.stageId === now.stage)?.stage) ?? now.stage);
  const endedAt = row.endedAt ?? row.createdAt;
  const multiDay = !sameDay(row.createdAt, endedAt);
  const followUpWhy = detail.followUp.ok ? null : detail.followUp.reason;
  const reopenWhy = detail.reopen.ok ? null : detail.reopen.reason;
  const disabledReason = followUpWhy && followUpWhy === reopenWhy
    ? `Follow-up run and Reopen item are off. ${archiveReason[followUpWhy]}`
    : [followUpWhy && `Follow-up run is off: ${archiveReason[followUpWhy]}`, reopenWhy && `Reopen item is off: ${archiveReason[reopenWhy]}`].filter(Boolean).join(" ");
  const whyId = `${tabId}-why`;
  return <><header className="ba-det-h"><div className="ba-det-top"><Outcome row={row} />{row.itemLabel && <span className="ba-mono">{row.itemLabel}</span>}{openStage ? <button className="ba-link" onClick={openStage}><RunLocation row={row} /> →</button> : <RunLocation row={row} />}<span className="ba-mono ba-id">{row.id}</span></div>
    <h2><InlineNote text={row.itemTitle || row.title} /></h2>
    <p className="ba-meta">{row.team && <>team {openTeam ? <button className="ba-link ba-mono" onClick={openTeam}>{row.team} →</button> : <span className="ba-mono">{row.team}</span>} · </>}
      {detail.lead && (detail.lead.agent || detail.lead.model) && <>team lead <span className="ba-mono">{[detail.lead.agent, detail.lead.model].filter(Boolean).join(" / ")}</span> · </>}
      {row.mode === "team" ? "Team mode" : "Delegation mode"}</p>
    <p className="ba-meta">{date(row.createdAt)} → {multiDay ? date(endedAt) : time(endedAt)} · {duration(row)}{row.rounds > 0 && ` · review rounds ${row.round} of ${row.rounds}`}</p>
    <div className="ba-actions"><button className="btn sm" onClick={() => void openReport()}>Open full report</button>
      <button type="button" className="btn sm" disabled={!detail.followUp.ok || followingUp || reopening} aria-describedby={followUpWhy ? whyId : undefined} onClick={() => { setError(null); setConfirmation("follow-up"); }}>Follow-up run</button>
      <button className="btn sm" disabled={!detail.reopen.ok || followingUp || reopening} aria-describedby={reopenWhy ? whyId : undefined} onClick={() => { setReopenError(null); setConfirmation("reopen"); }}>Reopen item</button><span ref={exportControl} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false); }} onKeyDown={event => {
      if (!menu) return;
      if (event.key === "Escape") { event.stopPropagation(); setMenu(false); exportControl.current?.querySelector<HTMLButtonElement>("button")?.focus(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
        const at = items.findIndex(item => item === event.target);
        items[(at + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length]?.focus();
      }
    }}><button className="btn sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Export ▾</button>{menu && <span role="menu" className="ba-menu" aria-label="Export">
      <button role="menuitem" onClick={() => void exportRun("markdown")}>Markdown summary</button>
      <button role="menuitem" onClick={() => void exportRun("json")}>JSON (whole run)</button>
      <button role="menuitem" aria-disabled={!!revealWhy || revealing} aria-describedby={`${tabId}-folder`}
        onClick={() => void exportRun("folder")}>{t("board.evidence.folder")}</button>
      <span className="tiny muted" id={`${tabId}-folder`}>{revealWhy || t("board.evidence.finder")}</span>
    </span>}</span>
    {revealing && <span role="status" className="small muted">{t("board.evidence.opening")}</span>}
      <button className="btn sm" disabled={draftBusy} onClick={() => void prepareDraft()}>Draft follow-up</button>
    </div>
    {(disabledReason || openLive) && <p id={whyId} className="ba-meta">{disabledReason}{openLive && <>{" "}<button type="button" className="ba-link" onClick={openLive}>Open its live run →</button></>}</p>}
    {row.followUpOf && <button type="button" className="ba-link ba-original" onClick={() => select(row.followUpOf!)}>Original run · {row.followUpOf}</button>}
    {error && confirmation !== "follow-up" && <p className="ba-alert" role="alert">{error}</p>}{notice && <p className="ba-notice" role="status">{notice}</p>}</header>
    <div className="ba-scroll ba-body">
    {confirmation === "follow-up" && <div className="ba-confirm" role="alertdialog" aria-labelledby="ba-follow-up-title" onKeyDown={event => { if (event.key === "Escape" && !followingUp) { event.stopPropagation(); setError(null); setConfirmation(null); } }}>
      <h3 id="ba-follow-up-title">Start a follow-up run?</h3>
      <p>Open a lead from {row.team} to follow up on <InlineNote text={row.title} />. Members will not start until you confirm the brief.</p>
      {error && <p className="ba-alert" role="alert">{error}</p>}
      <button type="button" className="btn sm" disabled={followingUp} onClick={() => { setError(null); setConfirmation(null); }}>Cancel</button>
      <button type="button" className="btn sm primary" ref={confirmButton} disabled={followingUp || !detail.followUp.ok} onClick={() => void startFollowUp()}>Start follow-up</button>
    </div>}
    {confirmation === "reopen" && <div className="ba-confirm" role="alertdialog" aria-labelledby="ba-reopen-title" onKeyDown={event => { if (event.key === "Escape" && !reopening) { event.stopPropagation(); setConfirmation(null); } }}>
      <h3 id="ba-reopen-title">Reopen {row.itemLabel || "item"}?</h3>
      <p>It goes back to the Inbox with this run's closing note (up to {REOPEN_NOTE_MAX} characters).</p>
      <blockquote className="ba-note"><Note text={trimReopenNote(detail.closing.text)} /></blockquote>
      {reopenError && <p className="ba-alert" role="alert">{reopenError}</p>}
      <button type="button" className="btn sm" disabled={reopening} onClick={() => setConfirmation(null)}>Cancel</button>
      <button type="button" className="btn sm primary" ref={confirmButton} disabled={reopening || !detail.reopen.ok} onClick={() => void reopenItem()}>Reopen item</button>
    </div>}
    {draft !== null && <section className="ba-export"><h3>Follow-up draft</h3><p>This draft does not start a run or link one to the original. Copy it to a new run and review it before confirming.</p><textarea className="textarea" aria-label="Follow-up draft" readOnly value={draft} onFocus={event => event.currentTarget.select()} /></section>}
    {exported && <section className="ba-export"><h3>Export: {exported.filename}</h3>
      {orca().files ? <button type="button" className="btn sm" disabled={savingExport} onClick={() => void saveExport()}>Save file</button> : <p>Copy the exported text and save it as a file.</p>}
      <button type="button" className="btn sm" onClick={() => void copyExport()}>Copy</button><textarea className="textarea" aria-label="Exported text" readOnly value={exported.text} onFocus={event => event.currentTarget.select()} /></section>}
    <section><h3>What happened</h3><blockquote className="ba-close"><ClosingNote text={withoutRepeatedTitle(detail.closing.text, row.title, row.itemTitle)} /><small>{detail.closing.source === "lead" ? "Closing note by the team lead" : "Recorded by the plugin"}</small></blockquote></section>
    {detail.problems.filter(problem => problem.part === "item").map((problem, index) => <p key={index}>Could not load item: {problem.message}</p>)}
    {detail.problems.filter(problem => problem.part === "journey").map(problem => <p className="ba-alert" key={problem.part}>Could not load journey: {problem.message}</p>)}
    {row.itemId && (detail.journey.length > 1 || now || openActivity) && <section>
      <div className="ba-section-heading"><h3>Journey of {row.itemLabel} <InlineNote text={row.itemTitle || row.title} /></h3>
        {openActivity && <button type="button" className="ba-link" onClick={openActivity}>Activity for this item →</button>}</div>
      <div className="ba-journey">
        {detail.journey.map((run, index) => <div className="ba-jstep" key={run.id}>{index > 0 && <Icon name="arrow-right" size={12} />}
          <button className={`ba-jbtn ba-out-${run.outcome ?? "unknown"}`} onClick={() => select(run.id)} aria-current={run.id === row.id ? "true" : undefined}>
            <i aria-hidden className="ba-dot" /><InlineNote text={run.stage || run.title} /><small>{day(run.endedAt ?? run.createdAt)}</small><span className="ba-visually-hidden"> · {outcome(run)}</span>
          </button></div>)}
        {now && <div className="ba-jstep">{detail.journey.length > 0 && <Icon name="arrow-right" size={12} />}
          <span className="ba-jnext">Now: {now.status === "waiting" ? "Waiting" : now.status === "needs" ? "Needs input" : nowLabel[now.kind]}{nowStage ? ` · ${nowStage}` : ""}</span></div>}
      </div>
    </section>}
    <section><h3>Brief against result</h3>{!detail.hasBrief ? <ArchiveEmpty title="No brief">This run had no brief.</ArchiveEmpty> : <ul className="ba-criteria">{detail.criteria.map(({ index, text, verdict }) => {
      const met = verdict?.met;
      return <li key={index}><span role="img" className={`ba-tick ${met === true ? "ok" : met === false ? "bad" : "mid"}`} aria-label={met === true ? "Met" : met === false ? "Not met" : "Not checked"}>{met === true ? "✓" : met === false ? "✕" : "·"}</span>
        <span><InlineNote text={text} /></span><small>{met == null ? "No verdict recorded" : "lead verified"}{verdict?.evidence && <> · <InlineNote text={verdict.evidence} /></>}</small></li>;
    })}</ul>}</section>
    <div role="tablist" aria-label="Run details" className="ba-tabs" onKeyDown={event => {
      const next = event.key === "ArrowRight" ? (tabIndex + 1) % tabs.length : event.key === "ArrowLeft" ? (tabIndex + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); setTab(tabs[next].name); (event.currentTarget.children[next] as HTMLElement).focus(); }
    }}>{tabs.map(({ name, count }, index) => <button key={name} id={`${tabId}-${index}`} role="tab" aria-controls={`${tabId}-panel`} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>{name} <span aria-hidden="true">{count}</span></button>)}</div>
    <div role="tabpanel" tabIndex={0} id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tabIndex}`} className="ba-panel">
      {(tab === "Decisions and checks" || tab === "Timeline") && detail.problems.filter(problem => problem.part === "events").map(problem => <p className="ba-alert" key={problem.part}>Could not load {problem.part}: {problem.message}</p>)}
      {tab === "Members" && (detail.members.length ? detail.members.map((member, index) => <ArchiveEntry key={index}
        mark={member.agent && <span aria-hidden><AgentAvatar agent={member.agent} model={member.model} size={23} /></span>}
        label={<><b>{member.role}</b><span className="ba-mono">{[member.agent, member.model].filter(Boolean).join(" / ")}</span></>}
        state={member.state} result={member.result && <InlineNote text={member.result} />}
      />) : <ArchiveEmpty title="No members recorded"><span>No members took part in this run.</span></ArchiveEmpty>)}
      {tab === "Tasks" && (detail.tasks.length ? detail.tasks.map(task => <ArchiveEntry key={task.id}
        mark={<span className="ba-mono ba-entry-id">{task.id}</span>} label={<b><InlineNote text={task.title} /></b>} state={task.state}
        result={<>{task.owner}{task.owner && task.result && " · "}{task.result && <InlineNote text={task.result} />}{task.sentBack && (task.owner || task.result ? " · sent back" : "sent back")}</>}
      />) : <ArchiveEmpty title="No tasks recorded"><span>This run has no task board entries.</span></ArchiveEmpty>)}
      {tab === "Decisions and checks" && (detail.decisions.length ? detail.decisions.map((decision, index) => <ArchiveEntry key={index}
        mark={<Icon name={decision.by === "exit code" ? "terminal" : "clipboard"} />}
        label={<b>{decision.text}</b>}
        state={decision.by === "jev"
          ? [t("board.jev.archive"), decision.score?.toFixed(2), decision.result].filter(Boolean).join(" · ")
          : decision.result}
        result={decision.by === "jev" ? date(decision.at) : <>by {decision.by} · {date(decision.at)}</>}
      />) : !evidence?.problem && !evidence?.checks.length && !evidence?.deletedOn && !detail.problems.some(problem => problem.part === "events") && <ArchiveEmpty title="No decisions or checks recorded"><span>Review decisions and check results appear here.</span></ArchiveEmpty>)}
      {tab === "Decisions and checks" && evidence && <EvidenceRows view={evidence} retry={retryDetail} heading={check => {
        const { title, state, count, actor, history } = checkRowParts(check);
        return <ArchiveEntry mark={<Icon name="eye" />} label={<b>{check.taskId} · {title}</b>} state={state}
          result={[actor.trim(), count, history].filter(Boolean).join(" · ")} />;
      }} />}
      {tab === "Changes" && (detail.changes.length ? <ul className="ba-paths ba-mono">{detail.changes.map(path => <li key={path}>{path}</li>)}</ul>
        : <ArchiveEmpty title="No files changed"><span>No changed paths were recorded for this run.</span></ArchiveEmpty>)}
      {tab === "Timeline" && (detail.timeline.length ? <ol className="ba-timeline">{detail.timeline.map((entry, index) => <li key={index}>
        <time className="ba-mono" dateTime={entry.at}>{multiDay ? date(entry.at) : time(entry.at)}</time><span>{entry.text}</span>
      </li>)}</ol> : !detail.problems.some(problem => problem.part === "events") && <ArchiveEmpty title="No events recorded"><span>Run events appear here in order.</span></ArchiveEmpty>)}
      {tab === "Timeline" && <button className="ba-link ba-original" onClick={() => void openReport()}>Open full report</button>}
    </div></div></>;
}

function ArchiveEntry({ mark, label, state, result }: { mark: ReactNode; label: ReactNode; state: string; result: ReactNode }) {
  return <div className="ba-entry">{mark}<div>
    <div className="ba-entry-top">{label}<Badge tone={stateColor[state]}>{state}</Badge></div>
    {result && <small>{result}</small>}
  </div></div>;
}
