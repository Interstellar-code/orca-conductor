import type { ReactNode } from "react";
import type { RunEvidenceView } from "../../shared/board-views";
import { EvidenceMedia } from "../approvals/ui-check";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { call } from "../orca";
import { usePolled } from "../panel/use-polled";
import { checkRowText, deletedNote } from "./model";

export function EvidenceRows({ view, retry, heading }: {
  view: RunEvidenceView; retry(): void; heading?(check: RunEvidenceView["checks"][number]): ReactNode;
}) {
  if (view.problem) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{view.problem}</Banner>;
  const note = deletedNote(view);
  return <>
    {view.checks.map(check => <div className="stack" key={JSON.stringify([check.runId, check.taskId, check.check])}>
      {heading ? heading(check) : <div className="small"><strong>{check.taskId}</strong> · {checkRowText(check)}</div>}
      {!note && <EvidenceMedia runId={check.runId} media={check} canOpen={view.canOpen} />}
    </div>)}
    {note && <div className="small muted">{note}</div>}
  </>;
}

export function ReportEvidence({ runId }: { runId: string }) {
  const { value, error, retry } = usePolled(runId, () => call("runEvidence", { runId }), 15_000);
  if (value && !error && !value.problem && !value.checks.length && !value.deletedOn) return null;
  const title = t("board.evidence.checks");
  return <section className="r-panel stack" aria-label={title}>
    <strong>{title}</strong>
    {error ? <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{error}</Banner>
      : value ? <EvidenceRows view={value} retry={retry} /> : <span role="status" className="small muted">{t("board.evidence.loading")}</span>}
  </section>;
}
