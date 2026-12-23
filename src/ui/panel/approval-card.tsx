import { useState, type CSSProperties, type ReactNode, type Ref } from "react";
import type { ApprovalAction, ApprovalCard as Card, ApprovalKind, ApprovalLink } from "../../shared/views";
import { UiCheckCard } from "../approvals/ui-check";
import { JevAdvice } from "../board/approvals/jev-advice";
import { screenshots } from "../evidence/model";
import { t } from "../i18n";
import { Banner, Button, Icon } from "../kit";
import { modelLabel } from "../limits/model";
import { call } from "../orca";
import { durationText } from "../run/common";

export type ApprovalDisposition = { kind: "dispatch" }
  | { kind: "handoff"; goTo(): void }
  | { kind: "disabled"; reason: string };
export type ApprovalPolicy = (action: ApprovalAction) => ApprovalDisposition;

const KIND: Record<ApprovalKind, readonly [icon: string, tone: string]> = {
  brief: ["file-text", "var(--c-brief)"],
  "plan-gate": ["clipboard", "var(--c-plans)"],
  "release-gate": ["merge", "var(--c-board)"],
  "generic-gate": ["clipboard", "var(--c-plans)"],
  "ui-check": ["eye", "var(--c-tasks)"],
  escalation: ["alert", "var(--bad)"],
  held: ["pause", "var(--c-reports)"],
  decision: ["help", "var(--c-reports)"],
  route: ["split", "var(--c-split)"],
};

export function retryLabel(card: Card): string {
  return card.retryModel ? t("board.limits.retryOn", { model: modelLabel(card.retryModel) }) : t("approvals.actions.retry");
}

export function approvalActionLabel(card: Card, action: ApprovalAction): string {
  if (action.name === "retry") return retryLabel(card);
  if (action.name === "approve" && card.kind === "release-gate" && card.continuation?.kind === "ship") {
    return t("approvals.actions.released");
  }
  if (action.name === "route") return t("approvals.actions.route");
  return action.label;
}

function waitingMs(card: Card, now: number): number {
  return Math.max(0, now - Date.parse(card.since));
}

function Header({ card, now }: { card: Card; now: number }) {
  const [icon, tone] = KIND[card.kind];
  return <span className="row">
    <span className="tile" style={{ "--tone": tone } as CSSProperties}><Icon name={icon} /></span>
    <span className="grow tiny muted">
      <strong className="approval-kind" style={{ "--tone": tone } as CSSProperties}>{t(`approvals.kinds.${card.kind}`)}</strong>
      {card.where.text && <> · {card.where.text}</>}
    </span>
    <span className="tiny muted" style={{ whiteSpace: "nowrap" }}>{t("approvals.cardAge", { age: durationText(waitingMs(card, now)) })}</span>
  </span>;
}

function briefSummary(card: Card): string {
  const brief = card.brief;
  if (!brief) return card.summary;
  const goal = t("approvals.briefGoal", { goal: brief.goal });
  return `${goal.replace(/\.?$/, ".")} ${[
    t("approvals.acceptance", { count: brief.acceptance }),
    t("approvals.briefRoles", { roles: brief.roles.join(", ") }),
    t("approvals.briefTasks", { count: brief.tasks }),
  ].join(" · ")}.`;
}

function AgentOffReason({ card, openAgents }: { card: Card; openAgents?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const label = t("board.limits.agentsLink");
  const index = card.summary.indexOf(label);
  const projectId = card.project.id;
  if (index < 0 || !projectId && !openAgents) return <span className="small muted">{card.summary}</span>;
  const open = async () => {
    if (openAgents) { openAgents(); return; }
    if (!projectId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await call("openBoard", { projectId, route: { tab: "settings", section: "agents" } });
      if (!result.ok) setError(result.error.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  return <>
    <span className="small muted">{card.summary.slice(0, index)}<button type="button" className="btn inline-link" disabled={busy} onClick={() => void open()}>{label}</button>{card.summary.slice(index + label.length)}</span>
    {error && <Banner tone="error">{t("approvals.openFailed", { error })}</Banner>}
  </>;
}

function CardDetail({ card, openAgents, compact }: { card: Card; openAgents?: () => void; compact?: boolean }) {
  switch (card.kind) {
    case "brief":
      return <span className="small muted">{briefSummary(card)}</span>;
    case "plan-gate":
    case "release-gate":
    case "generic-gate": {
      const continuation = card.continuation;
      return <>
        <span className="small muted">{card.summary}</span>
        {card.plan && <code className="muted">{card.plan.path}</code>}
        {continuation && <span className="tiny muted">{t(`approvals.continuation.${continuation.kind}`,
          continuation.kind === "ship" ? undefined : { target: continuation.label })}</span>}
      </>;
    }
    case "escalation": {
      if (!compact && card.escalation?.reason === "agent-off") return <AgentOffReason card={card} openAgents={openAgents} />;
      const retry = card.escalation?.retry;
      return <span className="small muted" title={retry ? card.actions.find(({ name }) => name === "retry")?.why ?? undefined : undefined}>{card.summary}</span>;
    }
    case "decision":
      return <>
        <span className="small muted">{card.decision?.question ?? card.summary}</span>
        {card.decision?.point && <span className="tiny muted">{card.decision.point}</span>}
      </>;
    case "held":
    case "route":
      return <span className="small muted">{card.summary}</span>;
    case "ui-check":
      return <span className="small muted">{card.evidence ? screenshots(card.evidence.total) : card.summary}</span>;
  }
}

function OpenLinks({ links, onOpen, disabled }: { links: ApprovalLink[]; onOpen(link: ApprovalLink): void; disabled?: boolean }) {
  const [first, ...more] = links.filter(({ kind }) => kind !== "item");
  if (!first) return null;
  return <>
    <Button size="sm" icon="external" onClick={() => onOpen(first)} disabled={disabled}>{t("approvals.actions.open")}</Button>
    {more.length > 0 && <details>
      <summary className="small">{t("approvals.actions.more")}</summary>
      <span className="stack">
        {more.map((link) => <Button key={link.kind} size="sm" onClick={() => onOpen(link)} disabled={disabled}>{link.label}</Button>)}
      </span>
    </details>}
  </>;
}

export function ApprovalCard({ card, now, policy, onOpen, renderActions, targetRef, openBusy, openAgents, compact = true, showAdvice }: {
  showAdvice?: boolean;
  compact?: boolean;
  card: Card; now: number; policy: ApprovalPolicy; onOpen(link: ApprovalLink): void;
  renderActions(policy: ApprovalPolicy, open: ReactNode): ReactNode;
  targetRef?: Ref<HTMLElement>; openBusy?: boolean;
  openAgents?: () => void;
}) {
  const aged = waitingMs(card, now) > 3_600_000;
  const report = card.kind === "ui-check" && card.links.find(link => link.kind === "run-report");
  const tone = KIND[card.kind][1];
  return <article aria-label={card.title} tabIndex={-1} ref={targetRef} className="card stack" style={{
    overflowWrap: "anywhere",
    ...(aged && { borderColor: `color-mix(in srgb, ${tone} 40%, var(--border))`, background: `color-mix(in srgb, ${tone} 6%, var(--card))` }),
  }}>
    <Header card={card} now={now} />
    <strong>{card.title}</strong>
    {card.kind === "ui-check" ? <UiCheckCard card={card} compact={compact} /> : <CardDetail card={card} openAgents={openAgents} />}
    {showAdvice && card.advice && card.project.id && <JevAdvice advice={card.advice} projectId={card.project.id} />}
    {renderActions(policy, report ? <Button size="sm" icon="external" onClick={() => onOpen(report)} disabled={openBusy}>
      {t("panel.evidence.report")}
    </Button> : <OpenLinks links={card.links} onOpen={onOpen} disabled={openBusy} />)}
  </article>;
}

/** Overview navigation only; no owner policy, action callbacks, or worker imports. */
export function ApprovalCardCompact({ card, now, onOpen }: { card: Card; now: number; onOpen(): void }) {
  const context = [card.run?.team, card.project.name].filter(Boolean).join(" · ");
  return <button type="button" className="card click stack" onClick={onOpen} style={{ textAlign: "start", overflowWrap: "anywhere", width: "100%" }}>
    <Header card={card} now={now} />
    <strong>{card.title}</strong>
    {context && <span className="tiny muted">{context}</span>}
    <CardDetail card={card} compact />
  </button>;
}
