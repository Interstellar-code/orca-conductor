import { useContext, useEffect, useRef, useState } from "react";
import type { IntakeStatus } from "../../shared/views";
import { t } from "../i18n";
import { Empty, Spinner } from "../kit";
import { InboxAdd } from "./inbox-add";
import { inboxTarget, type InboxTarget } from "../../shared/inbox-actions";
import { inboxError, readInboxSettings, useInboxPending, useInboxPendingOwner } from "./inbox-data";
import { InboxImport } from "./inbox-import";
import { InboxWaiting } from "./inbox-waiting";
import { selectorOf, type TabProps, type UseTabBadge } from "./tabs";
import { RefreshEpoch, ScopeLease } from "./use-polled";

export const useInboxBadge: UseTabBadge = (scope) => {
  const { pending, status, stale } = useInboxPendingOwner(scope);
  const known = pending && status && !stale && !pending.githubError;
  return known && pending.count > 0 ? { count: pending.count, tone: "muted" } : null;
};

function InboxForms({ projectId, status, titleRef, refresh }: {
  projectId: string; status: IntakeStatus | null; titleRef: React.RefObject<HTMLInputElement | null>; refresh(): void;
}) {
  const lease = useContext(ScopeLease);
  const epoch = useContext(RefreshEpoch);
  const [settings, setSettings] = useState<{ lease: AbortSignal | null; target: InboxTarget | null; error: string | null } | null>(null);
  const [discovered, setDiscovered] = useState<{ base: IntakeStatus | null; status: IntakeStatus | null } | null>(null);
  useEffect(() => {
    let mounted = true;
    const selector = { projectId };
    const publish = (target: InboxTarget | null, error: string | null) => {
      if (mounted && !lease?.aborted) setSettings({ lease, target, error });
    };
    void readInboxSettings(selector).then((value) => publish(inboxTarget(value, selector), value.ok ? null : value.error.message),
      (reason) => publish(null, inboxError(reason)));
    return () => { mounted = false; };
  }, [projectId, lease, epoch]);
  const current = settings?.lease === lease ? settings : null;
  const source = discovered?.base === status && discovered.status && status !== null
    ? { ...status, github: discovered.status.github } : discovered?.base === status && discovered.status ? discovered.status : status;
  return <>
    <InboxAdd projectId={projectId} status={source} target={current?.target ?? null} titleRef={titleRef} refresh={refresh} />
    <InboxImport projectId={projectId} status={source} target={current?.target ?? null} settingsError={current?.error ?? null}
      onStatus={(statusAfterBrowse) => setDiscovered({ base: status, status: statusAfterBrowse })} refresh={refresh} />
  </>;
}

export function InboxTab({ scope, refresh, hint, hintId, consumeHint }: TabProps) {
  const selector = selectorOf(scope);
  const { snapshot, reader } = useInboxPending(scope);
  const title = useRef<HTMLInputElement>(null);
  const consumed = useRef<number | null>(null);
  const projectId = selector && "projectId" in selector ? selector.projectId : null;
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  useEffect(() => {
    if (hint !== "add-request" || hintId === null || consumed.current === hintId || !title.current) return;
    title.current.focus();
    consumed.current = hintId;
    consumeHint(hintId);
  }, [hint, hintId, projectId, snapshot.loading, snapshot.unwired, consumeHint]);
  if (!scope.ready || (selector && snapshot.loading)) return <div className="empty row" role="status"><Spinner />{t("inbox.loading")}</div>;
  if (!selector) return <Empty icon="folder">{t("app.noFocusedProject")}</Empty>;
  if (snapshot.unwired) return <Empty icon="inbox">{t("sidebar.unavailable", { tab: t("sidebar.tabs.inbox") })}</Empty>;
  const refreshReads = () => { refresh(); void reader?.refresh(); };
  return <div className="stack inbox">
    {projectId ? <InboxForms key={projectId} projectId={projectId} status={status} titleRef={title} refresh={refreshReads} /> : null}
    <InboxWaiting scope={scope} selector={selector} />
  </div>;
}
