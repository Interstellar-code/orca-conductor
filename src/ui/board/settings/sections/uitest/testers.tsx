import { useRef, useState } from "react";
import { skillAgentName } from "../../../../team/validate";
import type { UiTestView } from "../../../../../shared/board-views";
import { allTesters, type UiKind, type UiTester } from "../../../../../shared/uitest";
import { t } from "../../../../i18n";
import { Badge, Chip, Icon, Switch } from "../../../../kit";
import { FieldError } from "../../controls";
import type { SettingsSectionProps } from "../index";

export const text = (key: string, values?: Record<string, string>) => t(`board.settings.uitest.${key}`, values);
const path = ["uitest", "testers"];
type Row = UiTestView["testers"][number];
type Kind = Exclude<UiKind, "orca">;
const icons = { orca: "eye", skill: "file-text", mcp: "data-flow", command: "terminal" };

function MarkPicker({ kind, view, start, listed, add, disabled }: {
  kind: Kind; view: UiTestView; start: string; listed: UiTester[]; add(id: string): void; disabled: boolean;
}) {
  const [name, setName] = useState("");
  const candidates = kind === "command" ? view.commands?.filter(c => c.id !== start)
    : (kind === "skill" ? view.skills : view.mcp)?.names.map(id => ({ id, name: id }));
  const taken = (id: string) => listed.some(row => row.id.toLowerCase() === id.toLowerCase());
  const choices = candidates?.filter(row => !taken(row.id));
  if (!choices) return <div className="bs-ui-line"><span role="alert">{text(`error.${kind}`)}</span>
    {kind !== "command" && <><input className="bs-input" aria-label={text("name")} value={name} disabled={disabled} onChange={event => setName(event.target.value)} />
      <button type="button" className="btn sm" disabled={disabled || !name.trim() || taken(name.trim())} onClick={() => add(name.trim())}>{text("add")}</button>
      {taken(name.trim()) && <small className="bs-field-error" role="alert">{text("duplicate")}</small>}</>}
  </div>;
  return <>
    {kind === "skill" && <small>{text("skillHelp")}</small>}
    <div className="bs-ui-line">{choices.length ? choices.map(c => <Chip key={c.id} title={c.name} disabled={disabled} onClick={() => add(c.id)}>{c.name}</Chip>) : <small>{text("empty")}</small>}</div>
  </>;
}

function TesterRow({ row, next, disabled, incomplete, update }: {
  row: Row; next?: UiTester; disabled: boolean; incomplete?: boolean; update(on?: boolean): void;
}) {
  const used = row.usedBy.length > 0;
  const protectedTester = used || incomplete;
  const usage = used ? text("used", { roles: row.usedBy.join(", ") }) : text(incomplete ? "incomplete" : "unused");
  const agents = row.kind === "orca" || row.kind === "command" ? text("every") : row.agents.map(skillAgentName).join(", ") || text("unknown");
  return <div><div>
    <div className="bs-ui-line"><strong title={row.name}>{row.name}</strong><Badge>{row.best}</Badge></div>
    <small>{row.what}</small>
    <small>{row.ref} · {agents} · {usage}{used && incomplete && ` · ${text("incomplete")}`}{row.note && ` · ${row.note}`}</small>
  </div><div className="bs-ui-action">
    <Switch label={text("offer", { name: row.name })} checked={row.offered} disabled={disabled || protectedTester && row.offered || !next} onChange={() => update(!next?.on)} />
    <small>{text(row.offered ? used ? "inUse" : "offered" : "hidden")}</small>
    {next?.on !== row.offered && <small>{text("pending", { value: text(!next ? "remove" : next.on ? "offered" : "hidden") })}</small>}
    {row.kind !== "orca" && !protectedTester && next && <button className="btn sm bs-link" type="button" aria-label={text("removeLabel", { name: row.name })} disabled={disabled} onClick={() => update()}>{text("remove")}</button>}
  </div></div>;
}

export function TestersBox({ view, draft, settings, disabled }: SettingsSectionProps & { view: UiTestView }) {
  const marks = useRef<Partial<Record<Kind, HTMLButtonElement | null>>>({});
  const [adding, setAdding] = useState<Kind | null>(null);
  const testers = (draft.read(path) as UiTester[] | undefined) ?? [];
  const listed = allTesters({ ...view.settings, testers });
  function update(id: string, kind: UiKind, on?: boolean) {
    const next = testers.filter(t => t.id !== id);
    if (on !== undefined && !(kind === "orca" && on)) next.push({ id, kind, on });
    const saved = settings.uitest?.testers;
    const unchanged = next.length === (saved?.length ?? 0) && next.every(({ id, kind, on }, i) => {
      const row = saved?.[i];
      return row?.id === id && row.kind === kind && row.on === on;
    });
    draft.change(path, unchanged ? saved : next);
    if (kind !== "orca" && (adding === kind || on === undefined)) marks.current[kind]?.focus();
    setAdding(null);
  }
  return <section className="bs-note-box"><h4>{text("testers")} <span className="bs-badge">{text("count", { number: String(view.testers.filter(t => t.offered).length) })}</span></h4>
    {view.usageIncomplete && <p className="bs-warning" role="status">{text("incompleteHelp")}</p>}
    {testers.length > 8 ? <small role="alert" className="bs-field-error">{text("limit")}</small> : <FieldError draft={draft} path={path} />}
    {(["orca", "skill", "mcp", "command"] as const).map(kind => <div key={kind} className="bs-ui-group" data-kind={kind}>
      <div className="bs-ui-line"><Icon name={icons[kind]} /><strong>{text(kind)}</strong><small>{text(`source.${kind}`)}</small>
        {kind !== "orca" && <button ref={node => { marks.current[kind] = node; }} className="btn sm" type="button" aria-expanded={adding === kind} disabled={disabled} onClick={() => setAdding(adding === kind ? null : kind)}>{text(`mark.${kind}`)}</button>}
      </div>
      {adding === kind && <MarkPicker kind={kind} view={view} listed={listed} disabled={disabled} start={String(draft.read(["uitest", "app", "start"]) ?? "")} add={id => update(id, kind, true)} />}
      <div className="bs-rows">{view.testers.filter(row => row.kind === kind).map(row => <TesterRow key={row.id} row={row} next={listed.find(t => t.id === row.id)}
        disabled={disabled} incomplete={view.usageIncomplete} update={on => update(row.id, kind, on)} />)}</div>
      {listed.filter(t => t.kind === kind && !view.testers.some(row => row.id === t.id)).map(({ id }) => {
        const name = kind === "command" ? view.commands?.find(command => command.id === id)?.name ?? id : id;
        return <div className="bs-ui-line" key={id}><small>{text("pending", { value: name })}</small>
          <button type="button" className="btn sm bs-link" disabled={disabled} aria-label={text("undoLabel", { name })} onClick={() => update(id, kind)}>{text("undo")}</button>
        </div>;
      })}
    </div>)}
  </section>;
}
