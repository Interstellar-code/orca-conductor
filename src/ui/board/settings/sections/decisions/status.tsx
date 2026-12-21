import { useEffect, useState } from "react";
import { t } from "../../../../i18n";
import { jevModels, type JevModels, type JevStatus } from "../../../jev/data";
import { FieldError, Unsaved } from "../../controls";
import type { SettingsSectionProps } from "../index";

export function ConnectionStatus({ status }: { status: JevStatus }) {
  const { mode, connected, keySaved, enabled, model, lastTest, blocked } = status;
  if (blocked === "state") return <p role="alert" className="bs-alert">{t("board.jev.state")}</p>;
  const label = mode === "off" && !connected ? "not-connected" : mode;
  return <div className="row wrap bs-small" role="status">
    <strong className="bs-connection" data-mode={mode}>{t(`board.jev.${label}`)}</strong>
    <span>{t(keySaved ? "board.jev.saved" : "board.jev.absent")}</span>
    <span>{t(enabled ? "board.jev.enabled" : "board.jev.disabled")}</span>
    {model && <span>{model === "rules" ? t("board.settings.decisions.rules") : model}</span>}
    {lastTest && <span>{t("board.jev.lastTest", { time: new Date(lastTest.at).toLocaleString(),
      result: t(lastTest.result.kind === "answer" ? "board.jev.result.answer" : `board.jev.none.${lastTest.result.reason}`) })}</span>}
    {blocked && <strong className="bs-warning">{t(`board.jev.${blocked}`)}</strong>}
  </div>;
}

export function useModels(status: JevStatus | null | undefined) {
  const [read, setRead] = useState<{ status: JevStatus; models: JevModels | null }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!status || status.blocked === "state") return;
    let current = true;
    void jevModels().then(models => { if (current) setRead({ status, models }); },
      () => { if (current) setRead({ status, models: null }); });
    return () => { current = false; };
  }, [status, attempt]);
  const models = read && read.status === status ? read.models : undefined;
  return { models, retry: () => { setRead(undefined); setAttempt(n => n + 1); } };
}

const path = ["jev", "model"];
export function ModelChoice({ status, draft, disabled, models, retry }: Pick<SettingsSectionProps, "draft" | "disabled"> & {
  status: JevStatus; models: JevModels | null | undefined; retry(): void;
}) {
  const selected = String(draft.read(path) ?? "");
  const names = models?.kind === "models" ? models.names : [];
  const error = models === null ? "modelsError" : models?.kind === "busy" ? "modelsBusy"
    : models?.kind === "state-unreadable" ? "modelsUnreadable" : models?.kind === "unavailable" ? "modelsUnavailable" : null;
  const turnOff = (model: string) => status.enabled && model !== status.model && model !== "rules";
  return <div className="bs-note-box row wrap">
    <label htmlFor="decision-model"><b>{t("board.settings.decisions.model")}</b></label>
    <select id="decision-model" className="bs-input" value={selected} disabled={disabled || !!status.blocked || models === undefined}
      onChange={event => {
        const model = event.target.value;
        draft.change(path, model);
        if (status.enabled) draft.change(["jev", "enabled"], !turnOff(model));
      }}>
      <option disabled value="">{t("board.settings.decisions.select")}</option>
      {selected && selected !== "rules" && !names.includes(selected) && <option disabled value={selected}>{selected}</option>}
      {names.map(name => <option key={name} value={name} disabled={!status.keySaved || models?.freshness !== "fresh"}>{t("board.settings.decisions.published", { model: name })}</option>)}
      <option value="rules">{t("board.settings.decisions.rules")}</option>
    </select>
    {error ? <span role="alert">{t(`board.jev.${error}`)} <button type="button" className="btn sm" onClick={retry}>{t("board.jev.retry")}</button></span>
      : <span className="bs-small">{t(`board.jev.${models?.freshness ?? status.freshness}`)}</span>}
    <Unsaved path={path} draft={draft} saved={status.model} />
    {turnOff(selected) && <span className="bs-warning">{t("board.settings.decisions.change")}</span>}
    <FieldError draft={draft} path={path} />
  </div>;
}
