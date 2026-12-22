import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { SettingsPatch } from "../../../../../shared/board-settings";
import { t } from "../../../../i18n";
import { Button } from "../../../../kit";
import { orca } from "../../../../orca";
import { jevDisconnect, jevRecover, jevRefreshModels, jevSetKey, jevTest, type JevStatus, type SetupReply } from "../../../jev/data";
import { useJev } from "../../../jev/use-jev";
import { ConnectionStatus, useModels } from "./status";

export function ApiSheet({ status, close, children }: { status?: JevStatus | null; close(): void; children?: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className="fb-dialog bs-jev-sheet" ref={dialog} aria-label={t("board.jev.title")} onClose={close}>
    <div className="stack">
      <h3>{t("board.jev.title")}</h3>
      {status && <ConnectionStatus status={status} />}
      {status && <span className="bs-small">{t(`board.jev.${status.freshness}`)}</span>}
      {children ?? <>
        <p>{t("board.jev.unavailable")}</p>
        <p className="bs-small">{t("board.jev.handoff")}</p>
        <div><Button size="sm" onClick={() => {
          setFailed(false);
          void orca().plugin.request("api.openConductorPanel", { jevSetup: true }).catch(() => setFailed(true));
        }}>{t("board.jev.open")}</Button></div>
        {failed && <p role="alert">{t("board.jev.openError")}</p>}
      </>}
      <p className="bs-small">{t("board.jev.privacy")}</p>
      <div className="row"><span className="grow" /><Button size="sm" onClick={() => dialog.current?.close()}>{t("board.jev.done")}</Button></div>
    </div>
  </dialog>;
}

type Action = "key" | "refresh" | "test" | "disconnect" | "recover";
function Result({ action, reply }: { action: Action; reply: SetupReply }) {
  const kind = "refusal" in reply ? reply.refusal : reply.result.kind;
  const success = { key: "saved", refresh: "models", test: "answer", disconnect: "disconnected", recover: "recovered" }[action] === kind;
  const reason = "result" in reply && reply.result.kind === "none" ? t(`board.jev.none.${reply.result.reason}`) : t(`board.jev.result.${kind}`);
  return <>
    <p role={success ? "status" : "alert"}>{!success && `${t(`board.jev.${action}Failed`)} `}{reason}</p>
    {"eventFailed" in reply && reply.eventFailed && <p role="alert">{t("board.jev.eventFailed")}</p>}
  </>;
}

// Only the separate verified dashboard harness mounts this component. The installed board has no setup actions.
export function DashboardSetup({ projectId, propose, close }: {
  projectId: string; propose(patches: SettingsPatch[]): Promise<boolean>; close(): void;
}) {
  const { status, retry, error } = useJev(projectId);
  const { models, retry: retryModels } = useModels(status);
  const key = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<"review" | "action">();
  const [result, setResult] = useState<{ action: Action; reply: SetupReply }>();
  const [refused, setRefused] = useState<"model" | "switch">();
  const [confirm, setConfirm] = useState(false);
  const blocked = !!pending || !!status?.blocked;
  const published = models?.kind === "models" && models.freshness === "fresh" ? models.names : [];
  const saved = status?.model;
  const testable = !!status?.keySaved && !!saved && published.includes(saved);
  const canEnable = testable && status.connected && status.lastTest?.result.kind === "answer";
  async function run(action: Action, request: Promise<SetupReply>) {
    setPending("action");
    setResult(undefined);
    setConfirm(false);
    const reply = await request;
    setResult({ action, reply });
    setPending(undefined);
    retry();
  }
  async function review(field: "model" | "switch", patches: SettingsPatch[]) {
    setPending("review");
    setRefused(undefined);
    setResult(undefined);
    try {
      if (!await propose(patches)) setRefused(field);
    } catch { setRefused(field); }
    finally { setPending(undefined); retry(); }
  }
  const feedback = (action: Action) => result?.action === action && <Result action={action} reply={result.reply} />;
  return <ApiSheet status={status} close={close}>
    {error && <p role="alert">{t("board.jev.setupError")} <Button size="sm" onClick={retry}>{t("board.jev.retry")}</Button></p>}
    {!status && !error && <p role="status">{t("board.jev.loading")}</p>}
    {status && status.blocked !== "state" && <>
      <label>{t("board.jev.key")}<input className="bs-input" type="password" autoComplete="off" required pattern=".*\S.*" ref={key} disabled={blocked} /></label>
      <small>{t("board.jev.keyHint")}</small>
      <div><Button size="sm" disabled={blocked} onClick={() => {
        const field = key.current!;
        if (!field.reportValidity()) return;
        const request = jevSetKey(projectId, field.value);
        field.value = "";
        void run("key", request);
      }}>{t("board.jev.save")}</Button></div>
      {feedback("key")}
      <div className="row wrap"><Button size="sm" disabled={blocked || !status.keySaved} onClick={() => void run("refresh", jevRefreshModels(projectId))}>{t("board.jev.refresh")}</Button>
        {models !== undefined && models?.kind !== "models" && <span role="alert">{t("board.jev.modelsError")} <Button size="sm" onClick={retryModels}>{t("board.jev.retry")}</Button></span>}</div>
      {feedback("refresh")}
      <label>{t("board.settings.decisions.model")}<select className="bs-input" disabled={blocked || !published.length} value={saved ?? ""} onChange={event => {
        const model = event.target.value;
        const patches: SettingsPatch[] = [{ path: ["jev", "model"], value: model }];
        if (status.enabled) patches.push({ path: ["jev", "enabled"], value: false });
        void review("model", patches);
      }}>
        <option value="" disabled>{t("board.settings.decisions.select")}</option>
        {saved && !published.includes(saved) && <option disabled value={saved}>{saved}</option>}
        {published.map(name => <option key={name}>{name}</option>)}
      </select></label>
      {refused === "model" && <p role="alert">{t("board.settings.decisions.patchFailed")}</p>}
      <div><Button size="sm" disabled={blocked || !testable} onClick={() => void run("test", jevTest(projectId, saved!))}>{t("board.jev.test")}</Button></div>
      {feedback("test")}
      <div className="row"><b className="grow">{t("board.jev.switch")}</b>
        <button type="button" className="bs-switch" role="switch" aria-label={t("board.jev.switch")} aria-checked={status.enabled}
          disabled={blocked || (!status.enabled && !canEnable)} onClick={() => void review("switch", [{ path: ["jev", "enabled"], value: !status.enabled }])} /></div>
      {!status.enabled && !canEnable && <small>{t("board.jev.switchHint")}</small>}
      {refused === "switch" && <p role="alert">{t("board.settings.decisions.patchFailed")}</p>}
      {pending === "review" && <p role="status">{t("board.jev.review")}</p>}
      {status.blocked && <Button size="sm" disabled={!!pending} onClick={() => void run("recover", jevRecover(projectId, status.generation))}>{t("board.jev.recover")}</Button>}
      {feedback("recover")}
      {confirm && <p>{t("board.jev.disconnectHint")}</p>}
      <div className="row"><Button size="sm" disabled={blocked || !status.keySaved} onClick={() => confirm ? void run("disconnect", jevDisconnect(projectId)) : setConfirm(true)}>
        {t(confirm ? "board.jev.confirm" : "board.jev.disconnect")}</Button>
        {confirm && <Button size="sm" onClick={() => setConfirm(false)}>{t("board.jev.cancel")}</Button>}</div>
      {feedback("disconnect")}
    </>}
  </ApiSheet>;
}
