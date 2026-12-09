import { useId, useState, type ReactNode } from "react";
import type { RunView } from "../../shared/views";
import { t } from "../i18n";
import { Badge } from "../kit";
import { timeText } from "./common";

const outcomeTone = {
  done: "var(--ok)",
  partial: "var(--warn)",
  failed: "var(--bad)",
  cancelled: undefined,
};

export function RunOutcomeBadge({ outcome }: Pick<RunView, "outcome">) {
  return <Badge tone={outcome ? outcomeTone[outcome] : undefined}>{t(`runEnd.outcome.${outcome ?? "unknown"}`)}</Badge>;
}

export function RunEndTime({ endedAt }: { endedAt: string }) {
  return <time dateTime={endedAt} title={new Date(endedAt).toLocaleString()}>{timeText(endedAt)}</time>;
}

// The report puts its facts between the trigger and the note; the Session keeps them together.
export function RunOverride({ run, children, labelNote = false }: {
  run: Pick<RunView, "status" | "outcomeBy" | "outcomeNote" | "derivedOutcome">;
  labelNote?: boolean;
  children(trigger?: ReactNode, details?: ReactNode): ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (run.status !== "closed" || run.outcomeBy !== "lead") return children();

  const trigger = (
    <button
      type="button"
      className="run-end-override tiny strong muted"
      aria-controls={id}
      aria-describedby={id}
      aria-expanded={open}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={(event) => { if (!event.currentTarget.matches(":focus-visible")) setOpen(false); }}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen(true)}
      onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}
    >{t("runEnd.override")}</button>
  );
  const details = (
    <>
      {run.outcomeNote ? (
        <div className={labelNote ? "r-reason run-end-note" : "small run-end-note"}>
          {labelNote ? <span className="r-field-label">{t("runEnd.noteLabel")}</span> : null}
          <span>{run.outcomeNote}</span>
        </div>
      ) : null}
      <div id={id} className="small muted" hidden={!open}>
        {t("runEnd.derived", { outcome: t(`runEnd.outcome.${run.derivedOutcome ?? "unknown"}`) })}
      </div>
    </>
  );
  return children(trigger, details);
}
