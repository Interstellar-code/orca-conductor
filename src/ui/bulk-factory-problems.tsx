import type { ReactNode } from "react";
import type { BulkFactoryResult } from "../shared/bulk-factory";
import { t } from "./i18n";
import { Banner } from "./kit";

export function BulkFactoryProblems({ result, catalogChanged, retry, resumeIndividually }: {
  result: BulkFactoryResult; catalogChanged: boolean; retry?: ReactNode; resumeIndividually?: boolean;
}) {
  const failed = result.projects.filter(({ writeError, readError }) => writeError || readError);
  if (!catalogChanged && !failed.length) return null;
  return <Banner tone="error" action={retry}>
    <strong>{t("board.pause.unconfirmed")}</strong>
    {catalogChanged && <div>{t("board.pause.catalogChanged")}</div>}
    {failed.map(({ projectId, name, root, writeError, readError }) => <div key={projectId} className="bulk-factory-problem">
      <strong>{name}</strong> <span className="small muted">{root}</span>
      {writeError && <div>{t("board.pause.writeError", { error: writeError })}</div>}
      {readError && <div>{t("board.pause.readError", { error: readError })}</div>}
    </div>)}
    {resumeIndividually && <div>{t("board.pause.resumeIndividually")}</div>}
  </Banner>;
}
