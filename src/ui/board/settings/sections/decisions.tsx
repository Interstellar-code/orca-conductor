import { useState } from "react";
import { Button, Icon } from "../../../kit";
import { ApiSheet } from "./decisions/api-sheet";
import { t } from "../../../i18n";
import { useJev } from "../../jev/use-jev";
import { ConnectionStatus, ModelChoice, useModels } from "./decisions/status";
import { DecisionTable } from "./decisions/table";
import type { SettingsSectionProps } from "./index";

export function Decisions(props: SettingsSectionProps) {
  const { status, live, loading, error, retry } = useJev(props.projectId, props.readOnly ? null : props.settings);
  const catalog = useModels(status);
  const [open, setOpen] = useState(false);
  const disabled = props.disabled || !!props.readOnly;
  return <section aria-label={t("board.settings.decisions.title")}>
    <div className="bs-section-head" data-icon="decisions"><span aria-hidden="true"><Icon name="help" /></span>
      <div className="grow"><h3>{t("board.settings.decisions.title")}</h3><p>{t("board.settings.decisions.subtitle")}</p></div>
      {status && <Button size="sm" onClick={() => setOpen(true)}>{t("board.jev.setup")}</Button>}
    </div>
    {open && status && <ApiSheet status={status} close={() => setOpen(false)} />}
    {loading && <p role="status" className="bs-small">{t("board.jev.loading")}</p>}
    {error && <p role="alert" className="bs-alert">{t("board.jev.setupError")} <button type="button" className="btn sm" onClick={retry}>{t("board.jev.retry")}</button></p>}
    {status && <>
      <ConnectionStatus status={status} />
      {status.blocked !== "state" ? <>
        <p className={live ? "muted" : "bs-note-box bs-dashed"}>{t(live ? "board.settings.decisions.intro" : "board.settings.decisions.off")}</p>
        <ModelChoice status={status} disabled={disabled} draft={props.draft} {...catalog} />
      </> : <div><button type="button" className="btn sm" onClick={retry}>{t("board.jev.retry")}</button></div>}
    </>}
    <DecisionTable {...props} live={live} disabled={disabled} />
    {live && <>
      <p className="bs-small"><b>{t("board.settings.decisions.later")}</b> · {t("board.settings.decisions.future")}</p>
      <div className="bs-decision-notes">{[["never", "protected"], ["logged", "record"], ["undo", "window"]].map(([title, detail]) =>
        <div className="bs-note-box" key={title}><b>{t(`board.settings.decisions.${title}`)}</b><small>{t(`board.settings.decisions.${detail}`)}</small></div>)}</div>
    </>}
  </section>;
}
