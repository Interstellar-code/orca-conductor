import type { BoardTab } from "../../../shared/board-views";
import type { DigestRow } from "../../../shared/views";
import { t } from "../../i18n";
import { Button, Empty, Spinner } from "../../kit";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";
import { durationText } from "../../run/common";
import type { BoardGo } from "../tabs";
import "./digest-view.css";

const text = (key: string, values?: Record<string, string | number>) => t(`board.activity.digest.${key}`, values);
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
type Row = DigestRow & { why?: string; ageMs?: number };
type Navigation = { go: BoardGo; readyTabs: readonly BoardTab[] };

function DigestList({ title, rows, go, readyTabs }: Navigation & { title: string; rows: readonly Row[] }) {
  if (!rows.length) return null;
  return <section className="stack">
    <h4>{title}</h4>
    <ul className="digest-items stack" role="list">{rows.map((row, index) => {
      const target = row.target;
      const label = `${row.label} ${row.title}`;
      return <li key={`${row.id}:${index}`}>
        {target && readyTabs.includes(target.tab)
          ? <button className="activity-item-link" type="button" title={label} onClick={() => go(target, { from: "activity" })}>{label}</button>
          : <strong title={label}>{label}</strong>}
        {(row.workstream || row.why || row.ageMs !== undefined) && <small className="muted">
          {[row.workstream, row.why, row.ageMs === undefined ? null : text("age", { age: durationText(row.ageMs) })].filter(Boolean).join(" · ")}
        </small>}
      </li>;
    })}</ul>
  </section>;
}

export function DigestView({ id, go, readyTabs }: Navigation & { id: string }) {
  const { value, error, retry } = usePolled(id, () => call("digest", { id }), 60_000);
  const failure = error ?? (value && !value.ok && value.error !== "gone" ? value.error : null);
  if (failure) return <div className="callout row wrap" role="alert">{text("error", { error: failure })} <Button size="sm" onClick={retry}>{t("board.activity.retry")}</Button></div>;
  if (!value) return <div className="row" role="status"><Spinner /> {text("loading")}</div>;
  if (!value.ok) return <Empty>{text("gone")}</Empty>;
  const digest = value.digest;
  const date = dateFormat.format(new Date(`${digest.id.slice(0, 10)}T12:00:00`));
  return <article className="digest-view stack">
    <header className="digest-heading">
      <div className="row wrap"><h2>{text("title", { date, slot: digest.slot })}</h2>{digest.late && <span className="chip">{text("late")}</span>}</div>
      <p className="muted">{text("description")}</p>
    </header>
    {digest.projects.map((project) => <section key={project.projectId} className="card stack" aria-label={project.name}>
      <header className="row wrap"><h3 title={project.name}>{project.name}</h3><span className="muted">{text("counts", { ...project.counts })}</span></header>
      <DigestList title={text("shipped")} rows={project.shipped} readyTabs={readyTabs} go={go} />
      <DigestList title={text("waiting")} rows={project.waiting} readyTabs={readyTabs} go={go} />
      <DigestList title={text("escalated")} rows={project.escalated} readyTabs={readyTabs} go={go} />
      {project.sections?.map((section) => <section key={section.id} className="stack"><h4 title={section.title}>{section.title}</h4>
        <ul className="digest-items stack" role="list">{section.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </section>)}
      {(project.fallbackMoves > 0 || project.stallNudges > 0) && <p className="muted">
        {[project.fallbackMoves && text("fallback", { count: project.fallbackMoves }), project.stallNudges && text("stall", { count: project.stallNudges })].filter(Boolean).join(" · ")}
      </p>}
    </section>)}
  </article>;
}
