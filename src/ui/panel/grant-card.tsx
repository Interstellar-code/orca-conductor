import { useCallback, useEffect, useRef, useState } from "react";
import { toJson } from "../../shared/json";
import type { ApprovalView, GrantRequestView, LeadView, OwnerResult } from "../../shared/views";
import type { OwnerApi } from "../../worker/approval-grants";
import { t } from "../i18n";
import { Badge, Button } from "../kit";
import { call, onChanged, orca } from "../orca";

type PlanGrant = Extract<ApprovalView, { kind: "plan" }>;
type Plan = NonNullable<NonNullable<LeadView["pendingBrief"]>["plan"]>;

// Owner methods are registered on the panel channel, not on the shared/socket API.
function ownerCall<K extends keyof OwnerApi>(name: K, input: Parameters<OwnerApi[K]>[0]) {
  return orca().plugin.request<Awaited<ReturnType<OwnerApi[K]>>>(`api.${name}`, toJson(input ?? {}));
}

const shortDigest = (digest: string) => digest.slice(0, "sha256:".length + 8);
const wrapText = { overflowWrap: "anywhere" } as const;

export function ApprovePlanButton({ digest, disabled, onApprove }: { digest: string; disabled: boolean; onApprove(): void }) {
  return (
    <>
      <Button block disabled={disabled} onClick={onApprove}>{t("app.approval.approve")}</Button>
      <span className="tiny muted">{t("app.approval.hint", { digest: shortDigest(digest) })}</span>
    </>
  );
}

export function GrantChip({ record, disabled, onWithdraw }: { record: PlanGrant; disabled: boolean; onWithdraw(action: "undoApproval" | "revokeApproval"): void }) {
  const { state } = record;
  if (state !== "granted") {
    const message = state === "used" && record.usedBy
      ? t("app.approval.used", { runId: record.usedBy.runId })
      : t(`app.approval.${state}`);
    return <span className="small muted" role="status" style={wrapText}>{message}</span>;
  }
  const time = new Intl.DateTimeFormat(orca().locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(record.expiresAt));
  return (
    <>
      <div className="row wrap">
        <span role="status"><Badge tone="var(--ok)">{t("app.approval.granted", { digest: shortDigest(record.planDigest), time })}</Badge></span>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onWithdraw("undoApproval")}>{t("app.approval.undo")}</Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onWithdraw("revokeApproval")}>{t("app.approval.revoke")}</Button>
      </div>
      <span className="tiny muted">{t("app.approval.exactRevision")}</span>
    </>
  );
}

export function PlanApproval({ lead, plan, canApprove }: { lead: LeadView; plan: Plan; canApprove: boolean }) {
  const [record, setRecord] = useState<PlanGrant | null>(null);
  const [readStatus, setReadStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lastRead = useRef(0);
  const { terminalId, path, projectId } = lead;
  const { path: planPath, phase, digest } = plan;
  const read = useCallback(() => {
    const id = ++lastRead.current;
    return call("approvalFor", { planPath, phase, workspacePath: path, projectId: projectId ?? undefined }).then((view) => {
      if (id !== lastRead.current) return;
      setRecord(view?.kind === "plan" ? view : null);
      setReadStatus("ready");
    }, () => {
      if (id !== lastRead.current) return;
      setRecord(null);
      setReadStatus("error");
    });
  }, [planPath, phase, path, projectId]);
  useEffect(() => {
    const unsub = onChanged(read);
    void read();
    return () => { ++lastRead.current; unsub(); };
  }, [read]);
  const expiry = record?.state === "granted" ? record.expiresAt : null;
  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(read, Math.max(0, Date.parse(expiry) - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [expiry, read]);

  const mutate = async (action: () => Promise<OwnerResult<{ record: ApprovalView }>>) => {
    setBusy(true);
    setError(undefined);
    try {
      const outcome = await action();
      if (!outcome.ok) setError(outcome.error);
      await read();
    } catch {
      setError(t("app.approval.actionFailed"));
    } finally {
      setBusy(false);
    }
  };
  const notice = error ?? (canApprove && projectId === null ? t("app.approval.noProject")
    : readStatus === "error" ? t("app.approval.readFailed") : undefined);
  return (
    <section className="stack" aria-label={t("app.approval.label")}>
      {record ? <GrantChip record={record} disabled={busy} onWithdraw={(action) => {
        void mutate(() => ownerCall(action, { approvalId: record.id, workspacePath: path, projectId: projectId ?? undefined }));
      }} /> : null}
      {canApprove && projectId !== null && record?.state !== "granted" && !(record?.state === "used" && record.planDigest === digest) ? (
        <>
          <span className="tiny muted" style={wrapText}>{phase === null
            ? t("app.approval.wholePlan", { path: planPath })
            : t("app.approval.phase", { path: planPath, phase })}</span>
          <ApprovePlanButton digest={digest} disabled={readStatus !== "ready" || busy} onApprove={() => {
            void mutate(() => ownerCall("grantApproval", { terminalId, projectId, planPath, phase, expectedDigest: digest }));
          }} />
        </>
      ) : null}
      {notice ? <span className="small bad" role="alert" style={wrapText}>{notice}</span> : null}
    </section>
  );
}

/** Read once for the owning surface; the card and a future badge can share this result. The request belongs to the worker, not a project or tab. */
export function usePendingGrantRequests() {
  const [requests, setRequests] = useState<GrantRequestView[]>([]);
  useEffect(() => {
    let lastRead = 0;
    const read = () => {
      const id = ++lastRead;
      void ownerCall("pendingGrants", {}).then((open) => {
        if (id === lastRead) setRequests(open);
      }, () => {
        if (id === lastRead) setRequests([]);
      });
    };
    const unsub = onChanged(read);
    read();
    return () => { ++lastRead; unsub(); };
  }, []);
  return requests;
}

export function TerminalRequestCard({ request }: { request: GrantRequestView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const deny = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await ownerCall("denyGrantRequest", { requestId: request.requestId });
      if (!result.ok) setError(result.error);
    } catch {
      setError(t("app.approval.actionFailed"));
    } finally {
      setBusy(false);
    }
  };
  const action = t(`app.approval.actions.${request.action}`);
  return (
    <section className="card stack" aria-label={t("app.approval.terminalLabel")} style={wrapText}>
      <strong>{t("app.approval.terminalTitle", { action, target: request.target })}</strong>
      <span className="small muted" style={{ whiteSpace: "pre-wrap" }}>{request.detail}</span>
      <div className="row wrap between">
        <span className="small">{t("app.approval.code")} <code>{request.code.slice(0, 3)} {request.code.slice(3)}</code></span>
        <Button size="sm" disabled={busy} onClick={() => void deny()}>{t("app.approval.deny")}</Button>
      </div>
      {error ? <span className="small bad" role="alert">{error}</span> : null}
    </section>
  );
}
