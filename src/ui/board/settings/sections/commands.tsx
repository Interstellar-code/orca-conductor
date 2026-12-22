import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommandFailure, CommandView } from "../../../../shared/board-views";
import type { FactoryCommand } from "../../../../shared/factory-settings";
import { resultChipText, type LastResult } from "../../../../shared/command-result";
import { commandUseConflict } from "../../../../shared/command-uses";
import { commandIdForName, type CommandProposal } from "../../../../shared/settings-review";
import { t } from "../../../i18n";
import { Badge, Button, Icon, Switch, useNow } from "../../../kit";
import { call, orca } from "../../../orca";
import { agoText } from "../../../run/common";
import { useLeaveGuard } from "../../leave-guard";
import { useJev } from "../../jev/use-jev";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";
import { useCommandRun } from "./commands/use-command-run";

const text = (key: string, vars?: Record<string, string | number>) => t(`board.settings.commands.${key}`, vars);
const blank: FactoryCommand = { id: "", name: "", line: "", timeoutMinutes: 10, scope: null };
function definition({ last, running, guarded, options, usedBy, ...command }: CommandView): FactoryCommand { return command; }

function judgeLabel({ judge, resultFile }: Pick<FactoryCommand, "judge" | "resultFile">, live: boolean) {
  if (live && judge === "jev") return t("board.jev.readsOutput");
  if (live && judge === "exit-then-jev") return t("board.jev.exitThen");
  return text(resultFile ? "file" : "exit");
}

export function CommandJudge({ resultFile, onChange, disabled, live, judge, onJudge }: {
  resultFile: boolean; onChange?(checked: boolean): void; disabled?: boolean;
  live: boolean; judge: FactoryCommand["judge"]; onJudge?(value: NonNullable<FactoryCommand["judge"]>): void;
}) {
  const effective = live ? judge ?? "exit" : "exit";
  return <div className="stack">
    {onJudge ? <label>{text("judge")}
      <select className="bs-input" value={effective} disabled={disabled || !live} onChange={event => {
        const value = event.target.value;
        if (value === "exit" || value === "exit-then-jev" || value === "jev") onJudge(value);
      }}>
        <option value="exit">{t("board.jev.exitCode")}</option>
        {live && <><option value="exit-then-jev">{t("board.jev.exitThen")}</option><option value="jev">{t("board.jev.readsOutput")}</option></>}
      </select>
    </label> : <div>{text("judge")} · <strong>{judgeLabel({ resultFile, judge }, live)}</strong></div>}
    {onJudge && !live && !resultFile && <small>{text("exit")}</small>}
    {resultFile && onJudge && effective === "exit" && <small>{text("file")}</small>}
    {resultFile && effective !== "exit" && !onChange && <small>{text("writeFile")}</small>}
    {onChange && <div className="row between">{text("writeFile")}<Switch label={text("writeFile")} checked={resultFile} onChange={onChange} disabled={disabled} /></div>}
    {resultFile && <small>{text("fileHelp")}</small>}
  </div>;
}

function Result({ last, running, guarded }: { last: LastResult | null; running: boolean; guarded?: boolean }) {
  if (guarded) return <Badge tone="var(--warn)">{text("interrupted")}</Badge>;
  const uncertain = last?.outcome === "unclear" || last?.outcome === "cancelled" || last?.outcome === "interrupted";
  return <Badge tone={running || !last ? undefined : last.ok ? "var(--ok)" : uncertain ? "var(--warn)" : "var(--bad)"}>
    {running ? text("running") : resultChipText(last)}
  </Badge>;
}

interface Edit { base: FactoryCommand; revision: string; value: FactoryCommand; timeout: string }
const fresh = (base: FactoryCommand, revision: string): Edit => ({ base, revision, value: base, timeout: String(base.timeoutMinutes) });

export function Commands({ projectId, settings, go, route, disabled, readOnly, refreshSettings, commandCache }: SettingsSectionProps) {
  const jev = useJev(projectId, readOnly ? null : settings);
  const readSequence = useRef(0);
  const readStarts = useRef(new WeakMap<object, number>());
  const { value: current, retry, error } = useSettingsRead(projectId, async () => {
    const sequence = ++readSequence.current;
    const response = await call("commands", { projectId });
    if (!response.ok) throw new Error(response.error.message);
    readStarts.current.set(response, sequence);
    return response;
  });
  useEffect(() => { if (commandCache && current) commandCache.current = current; }, [current, commandCache]);
  const data = current ?? ((error || readOnly) && commandCache?.current?.projectId === projectId ? commandCache.current : null);
  const flows = useSettingsRead(projectId, () => call("workstreams", { projectId }));
  const streams = flows.value?.workstreams ?? [];
  const scopeName = (id: string | null) => id ? streams.find(item => item.id === id)?.name ?? id : text("factory");
  const [selected, select] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState<{ revision: string; sequence: number } | null>(null);
  useEffect(() => {
    if (awaitingRefresh && current && (current.revision === awaitingRefresh.revision || (readStarts.current.get(current) ?? 0) > awaitingRefresh.sequence)) setAwaitingRefresh(null);
  }, [current, awaitingRefresh]);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState<CommandFailure["error"] | null>(null);
  const [next, setNext] = useState<{ id: string | null } | null>(null);
  const run = useCommandRun(projectId, retry);
  const now = useNow();
  const row = data?.commands.find(item => item.id === selected);
  const draft = edit ?? (data && selected !== null && (row || !selected) ? fresh(row ? definition(row) : blank, data.revision) : null);
  const command = draft?.value;
  const live = !!current?.live && !error && jev.live;
  const judgeChanged = !!edit && edit.base.judge !== edit.value.judge;
  const dirty = !!edit && (judgeChanged || edit.base.name !== edit.value.name.trim() || edit.base.line !== edit.value.line || edit.base.scope !== edit.value.scope
    || edit.base.timeoutMinutes !== edit.value.timeoutMinutes || !!edit.base.resultFile !== !!edit.value.resultFile);
  const locked = !!(disabled || readOnly || error || waiting || awaitingRefresh);
  const stale = !!edit && edit.revision !== data?.revision || failure?.code === "stale";
  const pending = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const guard = useRef<HTMLDivElement>(null);
  const saveStatus = useRef<HTMLDivElement>(null);
  const runStatus = useRef<HTMLDivElement>(null);
  const focusAfterSelection = useRef<HTMLButtonElement | "editor" | null>(null);
  useLayoutEffect(() => {
    if (next) {
      guard.current?.querySelector("button")?.focus({ preventScroll: true });
      guard.current?.scrollIntoView({ block: "nearest" });
    } else if (focusAfterSelection.current) {
      const target = focusAfterSelection.current === "editor" ? nameInput.current : focusAfterSelection.current;
      focusAfterSelection.current = null;
      target?.focus();
    }
  }, [next, selected]);
  useLayoutEffect(() => {
    if (waiting || failure || stale) saveStatus.current?.scrollIntoView({ block: "nearest" });
  }, [waiting, failure, stale]);
  useLayoutEffect(() => {
    if (run.error || run.completion?.status.state === "refused") runStatus.current?.scrollIntoView({ block: "nearest" });
  }, [run.error, run.completion]);
  function keepEditing() {
    setNext(null);
    nameInput.current?.focus();
  }
  function applySelection(id: string | null) {
    if (id === null) focusAfterSelection.current = selectedRow.current ?? newButton.current;
    else if (next) focusAfterSelection.current = "editor";
    pick(id);
  }
  function pick(id: string | null) {
    select(id); setEdit(null); setFailure(null); setNotice(""); setNext(null);
  }
  useEffect(() => { if (route?.tab === "settings") pick(route.new ? "" : route.command ?? null); }, [route]);
  function choose(id: string | null) {
    if (waiting) return;
    if (dirty) setNext({ id }); else applySelection(id);
  }
  function change(patch: Partial<FactoryCommand>, timeout = draft!.timeout) {
    if (!draft) return;
    setEdit({ ...draft, value: { ...draft.value, ...patch }, timeout });
    setNotice("");
    if (failure?.code !== "stale") setFailure(null);
  }
  function report(reason: unknown) { setFailure({ code: "error", message: reason instanceof Error ? reason.message : String(reason) }); }
  async function cancel() {
    try { await orca().plugin.request("api.cancelSettingsReview", { projectId }); }
    catch (reason) { report(reason); return false; }
  }
  useLeaveGuard(dirty || waiting, text("leave"), async () => {
    if (waiting && await cancel() === false) return false;
    pick(null);
  });
  const uses = row?.usedBy ?? [];
  const unreadable = uses.some(use => use.kind === "unreadable");
  const inFlight = !!row && (!!row.running || run.running === row.id);
  const removeReason = row?.guarded ? text("guarded") : unreadable ? text("unreadable") : uses.length ? text("inUse", { count: uses.length }) : inFlight ? text("active") : "";
  const invalid = judgeChanged && !live ? t("board.jev.judgeChanged")
    : !command?.name.trim() ? text("nameRequired") : command.name.trim().length > 60 ? text("nameLimit")
    : !command.line.trim() ? text("lineRequired") : command.line.length > 2000 ? text("tooLong")
    : !Number.isInteger(command.timeoutMinutes) || command.timeoutMinutes < 1 || command.timeoutMinutes > 120 ? text("timeoutInvalid")
    : command.scope && !streams.some(stream => stream.id === command.scope) ? text("scopeMissing")
    : command.scope && command.scope !== draft?.base.scope && commandUseConflict(uses, command.scope) ? text("scopeConflict") : "";
  const unsupported = command?.resultFile && !data?.capabilities.resultFile;
  const runReason = dirty || !row ? text("unsaved") : !data?.capabilities.runNow ? text("untrusted") : unsupported ? text("fileUnavailable") : "";
  async function propose(remove: boolean) {
    if (!draft || !command || !data || locked || pending.current || stale || run.pending || (remove ? !row || !!removeReason || dirty : !dirty || !!invalid)) return;
    const { base } = draft;
    const name = command.name.trim();
    const id = base.id || commandIdForName(name, data.commands.map(item => item.id));
    const value = { ...command, name, id };
    if (!value.resultFile && base.resultFile === undefined) delete value.resultFile;
    const proposal: CommandProposal = { projectId, revision: draft.revision, command: remove ? { kind: "remove", id, expect: base }
      : base.id ? { kind: "edit", id, expect: base, value } : { kind: "add", value } };
    pending.current = true;
    setWaiting(true); setNotice(""); setFailure(null);
    try {
      const answer = await orca().plugin.request<{ ok: true; revision: string } | CommandFailure>("api.settingsReview", proposal, { timeoutMs: 120000 });
      if (!answer.ok) setFailure(answer.error);
      else { setAwaitingRefresh({ revision: answer.revision, sequence: readSequence.current }); pick(remove ? null : id); setNotice(text("saved")); }
    } catch (reason) { report(reason); }
    finally { pending.current = false; setWaiting(false); retry(); refreshSettings?.(); }
  }
  if (!data) return error ? <ReadError retry={retry}>{error}</ReadError> : <p role="status">{text("loading")}</p>;
  const completed = run.completion;
  return <section aria-label={text("title")}>
    <div className="bs-section-head bs-command-head"><span aria-hidden="true"><Icon name="terminal" /></span>
      <div className="grow"><h3>{text("title")}</h3><p>{text("intro")}</p></div>
      <button type="button" className="btn sm" ref={newButton} disabled={locked} onClick={() => choose("")}>{text("new")}</button>
    </div>
    <p className="bs-note">{text("quick")}</p>
    {data.verdictsUnavailable && <div role="status" className="row wrap bs-warning">
      {t("board.jev.verdictError")} <Button size="sm" onClick={retry}>{t("app.retry")}</Button>
    </div>}
    {error && !readOnly && <ReadError retry={retry}>{error}</ReadError>}
    {readOnly && <p className="bs-warning">{text("readOnly")}</p>}
    {notice && <p role="status">{notice}</p>}
    {(waiting || run.pending) && <div className="bs-bar" role="status" ref={waiting ? saveStatus : undefined}><span>{text("waiting")}</span>
      <Button size="sm" onClick={() => void orca().plugin.request("api.openConductorPanel", {}).catch(report)}>{text("sidebar")}</Button>
      <Button size="sm" onClick={() => void (waiting ? cancel() : run.cancel())}>{text("cancel")}</Button>
    </div>}
    {run.error && <div ref={runStatus} role="alert" className="bs-alert">{run.error}</div>}
    {completed && <div ref={run.error ? undefined : runStatus} className={completed.status.state === "refused" ? "bs-alert" : "row wrap"} role={completed.status.state === "refused" ? "alert" : "status"}><strong>{data.commands.find(item => item.id === completed.id)?.name ?? completed.id}</strong>
      {completed.status.result && <Result last={completed.status.result} running={false} />}
      {completed.status.summary && <span style={{ whiteSpace: "pre-wrap" }}>{completed.status.summary}</span>}
      {completed.status.state === "refused" ? text("refused", { reason: completed.status.reason ?? "error" }) : completed.status.reason}
    </div>}
    {failure && failure.code !== "stale" && <div role="alert" className="bs-alert" ref={saveStatus}>{failure.message}</div>}
    {stale && <div className="bs-alert" role="alert" ref={saveStatus}>{text("stale")}<Button size="sm" disabled={waiting} onClick={() => { pick(selected); retry(); refreshSettings?.(); }}>{text("reload")}</Button></div>}
    {next && <div className="bs-bar" role="alertdialog" aria-label={text("leave")} ref={guard} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); keepEditing(); }
    }}><span>{text("leave")}</span>
      <Button onClick={keepEditing}>{text("keep")}</Button><Button variant="danger" onClick={() => applySelection(next.id)}>{text("discard")}</Button>
    </div>}
    <div className="bs-command-panes">
      <div className="bs-command-list">
        {!data.commands.length && <p className="bs-note-box">{text("empty")}</p>}
        {data.commands.map(item => <button key={item.id} type="button" className="bs-command-row" aria-current={item.id === selected || undefined}
          ref={item.id === selected ? selectedRow : undefined} disabled={waiting} onClick={() => choose(item.id)}>
          <span className="row wrap"><strong className="ellipsis" title={item.name}>{item.name}</strong><span className="bs-badge">{text("terminal")}</span>
            <span className="ellipsis muted" title={scopeName(item.scope)}>{scopeName(item.scope)}</span></span>
          <span className="mono ellipsis" title={item.line}>{item.line}</span>
          <span className="row wrap"><Result last={item.last} running={!!item.running || run.running === item.id} guarded={item.guarded} />
            <span className="bs-small">{judgeLabel(item, live)} · {text("minutes", { count: item.timeoutMinutes })} · {item.usedBy.some(use => use.kind === "unreadable") ? text("unreadable") : item.usedBy.length ? text("uses", { count: item.usedBy.length }) : text("unused")}</span></span>
        </button>)}
      </div>
      {selected && !row && !draft && !notice && <p role="alert">{text("missing")}</p>}
      {command && draft && <aside className="stack bs-command-editor" aria-label={text("editor")}>
        <header className="row between"><strong className="ellipsis" title={command.name}>{command.name || text("newTitle")}</strong>
          <Button size="sm" icon="x" variant="ghost" title={text("close")} disabled={waiting} onClick={() => choose(null)} /></header>
        <label>{text("name")}<input ref={nameInput} className="bs-input" disabled={locked} value={command.name} onChange={e => change({ name: e.target.value })} /></label>
        <label>{text("line")}<textarea rows={3} className="bs-input" spellCheck={false} disabled={locked} value={command.line} onChange={e => change({ line: e.target.value })} /></label>
        <div><small>{text("length", { count: command.line.length })} · {text("shell")}</small>
          {command.line.includes("\n") && <small className="bs-warning">{text("multiline")}</small>}</div>
        <div className="bs-command-options"><label>{text("scope")}<select className="bs-input" disabled={locked} value={command.scope ?? ""} onChange={e => change({ scope: e.target.value || null })}>
          <option value="">{text("factory")}</option>
          {command.scope && !streams.some(item => item.id === command.scope) && <option disabled value={command.scope}>{command.scope}</option>}
          {streams.map(item => <option key={item.id} value={item.id} disabled={draft.base.scope !== item.id && !!commandUseConflict(uses, item.id)}>{item.name}</option>)}
        </select></label>
        <label>{text("timeout")}<input type="number" className="bs-input" min={1} max={120} disabled={locked} value={draft.timeout} onChange={e => change({ timeoutMinutes: Number(e.target.value) }, e.target.value)} /></label></div>
        {(flows.error || flows.value?.projectProblems?.length) ? <ReadError retry={flows.retry}>{flows.error ?? flows.value?.projectProblems?.[0]?.message}</ReadError> : null}
        {jev.error && <ReadError retry={jev.retry}>{t("board.jev.error")}</ReadError>}
        <CommandJudge live={live} judge={command.judge} resultFile={!!command.resultFile} disabled={locked}
          onJudge={judge => change({ judge: judge === "exit" && !draft.base.judge ? undefined : judge })}
          onChange={data.capabilities.resultFile ? resultFile => change({ resultFile }) : undefined} />
        {unsupported && <p className="bs-warning">{text("fileUnavailable")}</p>}
        <div className="row wrap">{text("last")} <Result last={row?.last ?? null} running={inFlight} guarded={row?.guarded} />
          {!inFlight && !row?.guarded && <span className="muted">{row?.last ? agoText(row.last.at, now) : text("never")}</span>}
        </div>
        {row?.guarded && <p className="bs-warning" role="status">{removeReason}</p>}
        {row && <div>{text("used")}{!uses.length && <small>{text("unused")}</small>}
          {uses.map((use, index) => {
            if (use.kind === "unreadable") return null;
            const route = use.route;
            return route ? <button className="btn ghost sm bs-command-use" type="button" title={use.label} key={index} onClick={() => go(route)}>{use.label}</button>
              : <small key={index} className="ellipsis" title={use.label}>{use.label}</small>;
          })}
        </div>}
        {removeReason && !row?.guarded && <p className="bs-note">{removeReason}</p>}
        {invalid && <p className="bs-warning">{invalid}</p>}
        {runReason && !unsupported && !row?.guarded && <p className="bs-note">{runReason}</p>}
        <div className="row wrap">
          {row && <Button size="sm" variant="danger" disabled={locked || dirty || stale || !!removeReason || run.busy} onClick={() => void propose(true)}>{text("remove")}</Button>}
          <Button size="sm" disabled={locked || !!runReason || run.busy || inFlight || row?.guarded || stale || !!invalid} onClick={() => row && void run.propose(row.id, data.revision)}>{text("run")}</Button>
          <Button size="sm" variant="primary" disabled={locked || !dirty || !!invalid || stale || run.pending} onClick={() => void propose(false)}>{text("save")}</Button>
        </div>
      </aside>}
    </div>
  </section>;
}
