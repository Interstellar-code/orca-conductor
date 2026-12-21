import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { INTAKE_DETAILS_MAX, INTAKE_TITLE_MAX, type IntakeAddFields } from "../../shared/intake";
import type { RouteTargetOption } from "../../shared/routing";
import type { IntakeStatus, RouteTargetsView } from "../../shared/views";
import { WORK_ITEM_KINDS, type WorkItemKind } from "../../shared/work-items";
import { t } from "../i18n";
import { AutoText, Banner, Button, Field, Icon, Segmented, Switch } from "../kit";
import { sameInboxTarget, type InboxActions, type InboxAddState, type InboxTarget } from "../../shared/inbox-actions";
import { InboxActionsContext, inboxError, readInboxTargets } from "./inbox-data";
import { inboxSources } from "./inbox-model";
import { RefreshEpoch, ScopeLease } from "./use-polled";

interface AddDraft { title: string; details: string; kind: WorkItemKind; goesTo: IntakeAddFields["goesTo"]; target: InboxTarget | null }
interface AddView { draft: AddDraft; result: InboxAddState | null; busy: boolean; hydrated: boolean; error: string | null; storage: boolean }
const emptyDraft: AddDraft = { title: "", details: "", kind: "feature", goesTo: null, target: null };
const initialView: AddView = { draft: emptyDraft, result: null, busy: false, hydrated: false, error: null, storage: false };

function addSession(actions: InboxActions, projectId: string) {
  const selector = { projectId };
  let view = initialView;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<AddView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };
  async function run(write: () => Promise<InboxAddState | null>, hydrate = false) {
    if (!actions.enabled || view.busy) return;
    const storage = actions.storageReady();
    if (!storage) { set({ hydrated: true, storage, error: t("inbox.storageUnavailable") }); return; }
    set({ busy: true, error: null, storage });
    try {
      const result = await write();
      if (!result) set({ result: null });
      else if (result.state === "abandoned") set({ result: null, draft: emptyDraft });
      else if (result?.state === "committed") set({ result, draft: { ...emptyDraft, target: actions.resetIssueChoice ? null : result.target } });
      else if (result) {
        const { title, details, kind, goesTo } = result.fields;
        // The current frame can retain the original input's whitespace; reload restores normalized fields.
        const draft = hydrate && !view.draft.title ? { title, details, kind, goesTo, target: result.target } : view.draft;
        set({ result, draft });
      }
    } catch (reason) { set({ error: inboxError(reason) }); }
    finally { set({ busy: false, hydrated: true }); }
  }
  return {
    snapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    hydrate() {
      if (!view.hydrated && !view.busy) void run(() => actions.checkAdd(selector), true);
    },
    edit(patch: Partial<AddDraft>) {
      if (!view.busy && (!view.result || view.result.state === "committed")) {
        set({ draft: { ...view.draft, ...patch }, result: null, error: null });
      }
    },
    submit(fields: IntakeAddFields, target: InboxTarget | null) { return run(() => actions.add(selector, fields, target)); },
    discard(attemptId: string) {
      return run(async () => {
        if (!actions.discardAdd) throw new Error(t("inbox.liveDenied"));
        await actions.discardAdd(selector, attemptId);
        return null;
      });
    },
    resume(requestId: string) { return run(() => actions.resume(selector, requestId)); },
    check() { return run(() => actions.checkAdd(selector), true); },
  };
}
const sessions = new WeakMap<InboxActions, Map<string, ReturnType<typeof addSession>>>();

function useInboxAddRecovery(projectId: string) {
  const actions = useContext(InboxActionsContext);
  let cache = sessions.get(actions);
  if (!cache) { cache = new Map(); sessions.set(actions, cache); }
  let session = cache.get(projectId);
  if (!session) { session = addSession(actions, projectId); cache.set(projectId, session); }
  const view = useSyncExternalStore(session.subscribe, session.snapshot);
  useEffect(() => session.hydrate(), [session]);
  return { actions, session, view };
}

const kinds = WORK_ITEM_KINDS.map((value) => ({ value, label: t(`inbox.${value}`) }));
const routeKey = (route: RouteTargetOption | IntakeAddFields["goesTo"]) => route ? `${route.workstream}/${route.block}` : "";
function routeStage(option: RouteTargetOption): option is RouteTargetOption & { block: string } { return option.block !== null; }

interface AddProps {
  projectId: string;
  status: IntakeStatus | null;
  target: InboxTarget | null;
  submitLabel?: string;
  jevLive?: boolean;
  refresh(): void;
}

export function InboxAdd({ projectId, status, target, submitLabel, jevLive, refresh }: AddProps) {
  const { actions, session, view } = useInboxAddRecovery(projectId);
  const { draft, result, busy, error, storage, hydrated } = view;
  const [delegate, setDelegate] = useState(false);
  useEffect(() => {
    if (!jevLive || result?.state === "committed") setDelegate(false);
  }, [jevLive, projectId, result]);
  const lease = useContext(ScopeLease);
  const epoch = useContext(RefreshEpoch);
  const [targets, setTargets] = useState<{ lease: AbortSignal | null; value: RouteTargetsView | null; error: string | null } | null>(null);
  const generation = useRef(0);
  const [reload, retryRoutes] = useState(0);
  useEffect(() => {
    const id = ++generation.current;
    const publish = (value: RouteTargetsView | null, error: string | null) => {
      if (id === generation.current && !lease?.aborted) setTargets({ lease, value, error });
    };
    void readInboxTargets({ projectId }).then((reply) => publish(reply, reply.ok ? null : reply.error.message), (reason) => publish(null, inboxError(reason)));
    return () => { generation.current++; };
  }, [projectId, lease, epoch, reload]);
  const selected = targets?.lease === lease && targets.value?.ok && targets.value.projectId === projectId ? targets.value : null;
  const routes = selected?.options.filter(routeStage) ?? [];
  const stage = routes.find((option) => routeKey(option) === routeKey(draft.goesTo));
  const auto = t(jevLive ? "board.jev.auto" : "inbox.auto");
  const delegated = jevLive && delegate && !draft.goesTo;
  const source = inboxSources(status);
  const recovery = result && result.state !== "committed" ? result : null;
  const editable = !busy && !recovery;
  const optedIn = draft.target !== null;
  const originalMatches = !optedIn || sameInboxTarget(draft.target, target);
  const canIssue = source.github && target !== null;
  const title = draft.title.trim();
  const requestError = title.length > INTAKE_TITLE_MAX ? t("inbox.invalidTitle")
    : draft.details.length > INTAKE_DETAILS_MAX ? t("inbox.invalidDetails")
    : !WORK_ITEM_KINDS.includes(draft.kind) ? t("inbox.invalidKind")
    : draft.goesTo && !stage ? t("inbox.invalidRoute") : null;
  const reason = !actions.enabled ? t("inbox.liveDenied") : !hydrated ? t("inbox.loading") : !storage ? t("inbox.storageUnavailable")
    : source.manualReason || (optedIn && (!canIssue || !originalMatches) ? source.githubReason ?? t("inbox.targetChanged") : null);
  const routeError = targets?.lease === lease ? targets.error : null;
  const canAdd = editable && !reason && !requestError && title.length > 0;
  const recoveryText = recovery?.state === "incomplete" ? t("inbox.addIncomplete", { error: recovery.message })
    : recovery?.state === "not-seen" ? t(recovery.attemptId ? "board.inbox.unrecorded" : "inbox.addNotSeen")
    : recovery?.state === "unknown" ? t("inbox.addUnknown", { error: recovery.error }) : null;
  return (
    <section className="card stack inbox-card" aria-label={t("inbox.addTitle")}>
      <header className="row">
        <span className="tile inbox-edit-tile"><Icon name="edit" /></span>
        <div><h2 className="h2">{t("inbox.addTitle")}</h2><p className="tiny muted">{t("inbox.addIntro")}</p></div>
      </header>
      <Field label={t("inbox.title")} hint={title.length >= 180 ? t("inbox.countTitle", { count: title.length }) : undefined}>
        <input className="input" placeholder={submitLabel ? t("board.inbox.titlePlaceholder") : undefined} value={draft.title} readOnly={!editable} onChange={(event) => session.edit({ title: event.target.value })} />
      </Field>
      <Field label={t("inbox.details")}><AutoText placeholder={submitLabel ? t("board.inbox.detailsPlaceholder") : undefined} value={draft.details} readOnly={!editable} onChange={(details) => session.edit({ details })} /></Field>
      <div className="row wrap inbox-add-options" data-jev-live={jevLive || undefined}>
        <div className="stack" role="group" aria-label={t("inbox.kind")}>
          <span className="label">{t("inbox.kind")}</span>
          <Segmented value={draft.kind} options={kinds} disabled={!editable} onChange={(kind) => session.edit({ kind })} />
        </div>
        <Field label={t("inbox.goesTo")}>
          <select className="input" value={delegated ? "jev" : routeKey(draft.goesTo)}
            title={draft.goesTo ? stage?.title ?? t("inbox.invalidRoute") : delegated ? t("board.jev.choose") : auto}
            disabled={!editable} onChange={(event) => {
              setDelegate(event.target.value === "jev");
              const route = routes.find((option) => routeKey(option) === event.target.value);
              session.edit({ goesTo: route ? { workstream: route.workstream, block: route.block } : null });
            }}>
            <option value="">{auto}</option>
            {jevLive && <option value="jev">{t("board.jev.choose")}</option>}
            {draft.goesTo && !stage ? <option value={routeKey(draft.goesTo)}>{t("inbox.invalidRoute")}</option> : null}
            {routes.map((option) => <option key={routeKey(option)} value={routeKey(option)}>{option.title}</option>)}
          </select>
        </Field>
      </div>
      {delegated && <p className="tiny muted">{t("board.jev.precedence")}</p>}
      <div className="row between">
        <div><div className="strong">{t("inbox.openIssue")}</div><p className="tiny muted">
          {(draft.target ?? target) ? t("inbox.issueDisclosure", { repository: (draft.target ?? target)!.repository }) : t("inbox.issueDisclosureUnknown")}
        </p></div>
        <Switch label={t("inbox.openIssue")} checked={optedIn} disabled={!editable || (!optedIn && (!actions.enabled || !canIssue))}
          onChange={(checked) => session.edit({ target: checked ? target : null })} />
      </div>
      {routeError ? <Banner tone="error" action={<Button onClick={() => retryRoutes((n) => n + 1)}>{t("inbox.retry")}</Button>}>{routeError}</Banner> : null}
      {requestError && editable ? <p className="tiny" role="status">{requestError}</p> : null}
      {reason && !busy ? <p className="tiny muted">{reason}</p> : null}
      {error ? <Banner tone="error" action={<Button onClick={() => { refresh(); void session.check(); }}>{t("inbox.retry")}</Button>}>{error}</Banner> : null}
      {recoveryText ? <Banner tone="error">{recovery?.replyError ? `${recovery.replyError} ` : ""}{recoveryText}</Banner> : null}
      {recovery ? <div className="row wrap">
        <Button disabled={busy} onClick={() => void session.check()}>{t("inbox.checkStatus")}</Button>
        {recovery.state === "not-seen" && recovery.attemptId && actions.discardAdd
          ? <Button disabled={busy} onClick={() => void session.discard(recovery.attemptId!)}>{t("board.inbox.releaseAdd")}</Button> : null}
        {recovery.state === "incomplete" ? <Button disabled={busy || !!reason} onClick={() => void session.resume(recovery.requestId).then(refresh)}>{t("inbox.resume")}</Button> : null}
      </div> : null}
      {result?.state === "committed" ? <p role="status">{t("inbox.added")}</p> : null}
      <Button variant="primary" icon="plus" block disabled={!canAdd} onClick={() => {
        if (canAdd) void session.submit({ title, details: draft.details, kind: draft.kind, goesTo: draft.goesTo, openIssue: optedIn }, draft.target).then(refresh);
      }}>{busy ? t("inbox.adding") : submitLabel ?? t("inbox.add")}</Button>
    </section>
  );
}
