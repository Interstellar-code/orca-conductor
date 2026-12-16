import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FactoryStatusView } from "../../shared/views";
import { t } from "../i18n";
import { Banner, Button, Icon } from "../kit";
import { call, callOwner } from "../orca";
import { onSidebarChanged } from "./changed";
import { age } from "./runs-model";
import { holdTime } from "../run/common";

interface FactoryHeader {
  projectState: ReactNode;
  action: ReactNode;
  banner: ReactNode;
  refresh(): void;
}

const inactive: FactoryHeader = { projectState: null, action: null, banner: null, refresh() {} };

interface Binding {
  projectId: string;
  lease: AbortSignal;
  request: number;
  status: FactoryStatusView | null;
  statusError: string | null;
  writeError: string | null;
}

/** A write outlives focus; its readback belongs only to the lease that starts it. */
export function useFactoryHeader(projectId: string | null, lease?: AbortSignal | null): FactoryHeader {
  const current = useRef<Binding | null>(null);
  const guarded = useRef(new Map<string, "writing" | Binding>());
  const [, redraw] = useState(0);

  const readStatus = useCallback(async (binding: Binding, readback = false) => {
    const { projectId, lease } = binding;
    if (lease.aborted || current.current !== binding || (!readback && guarded.current.has(projectId))) return;
    const request = ++binding.request;
    try {
      const result = await call("factoryStatus", { projectId });
      if (current.current !== binding || lease.aborted || request !== binding.request) return;
      if (!result.ok) throw new Error(result.error.message);
      if (result.projectId !== projectId) throw new Error(t("factory.header.mismatch"));
      binding.status = result;
      binding.statusError = null;
    } catch (reason) {
      if (current.current !== binding || lease.aborted || request !== binding.request) return;
      binding.statusError = reason instanceof Error ? reason.message : String(reason);
    } finally {
      if (readback && guarded.current.get(projectId) === binding) guarded.current.delete(projectId);
      if (current.current === binding && !lease.aborted && request === binding.request) redraw((value) => value + 1);
    }
  }, []);

  useLayoutEffect(() => {
    if (!projectId || !lease || lease.aborted) return;
    const binding: Binding = { projectId, lease, request: 0, status: null, statusError: null, writeError: null };
    current.current = binding;
    const poll = () => { void readStatus(binding); };
    const releaseReadback = () => {
      if (guarded.current.get(projectId) === binding) guarded.current.delete(projectId);
    };
    lease.addEventListener("abort", releaseReadback, { once: true });
    poll();
    const unsubscribe = onSidebarChanged(poll);
    const interval = setInterval(poll, 15_000);
    return () => {
      current.current = null;
      releaseReadback();
      lease.removeEventListener("abort", releaseReadback);
      unsubscribe();
      clearInterval(interval);
    };
  }, [projectId, lease, readStatus]);

  const refresh = () => {
    const binding = current.current;
    if (binding && binding.projectId === projectId && binding.lease === lease) void readStatus(binding);
  };

  const binding = current.current;
  if (!binding || binding.projectId !== projectId || binding.lease !== lease || lease.aborted) return lease ? { ...inactive, refresh } : inactive;

  const activate = async () => {
    const { projectId, lease, status } = binding;
    if (current.current !== binding || lease.aborted || !status || binding.statusError || guarded.current.has(projectId)) return;
    guarded.current.set(projectId, "writing");
    binding.request++;
    binding.writeError = null;
    redraw((value) => value + 1);
    let error: string | null = null;
    try {
      if (status.paused) {
        const result = await callOwner("resume", { projectId });
        if (!result.ok) error = t("factory.header.resumeRefused", { error: result.error });
      } else {
        const result = await call("pause", { projectId });
        if (!result.ok) error = t("factory.header.pauseRefused", { error: result.error.message });
      }
    } catch (reason) {
      error = t("factory.header.transport", { error: reason instanceof Error ? reason.message : String(reason) });
    }
    const next = current.current;
    if (next?.projectId !== projectId || next.lease.aborted) {
      guarded.current.delete(projectId);
      return;
    }
    if (next === binding) next.writeError = error;
    guarded.current.set(projectId, next);
    await readStatus(next, true);
  };

  const { status, statusError, writeError } = binding;
  const busy = guarded.current.has(binding.projectId);
  const disabled = busy || statusError !== null;
  const title = status?.paused ? t("factory.header.resumeTitle") : t("factory.header.pauseTitle");
  return {
    projectState: status ? <> · {t(status.paused ? "factory.header.paused" : "factory.header.running")}</> : null,
    action: status ? <button type="button" className="btn ghost sm icon" title={title} aria-label={title} aria-busy={busy}
      disabled={disabled} onClick={activate}><Icon name={status.paused ? "play" : "pause"} /></button> : null,
    banner: <>
      {status?.paused ? <div className="card row wrap factory-pause-banner" role="status">
        <Icon name="pause" />
        <span className="grow">
          {t("factory.header.banner")}
          {status.pausedSince || status.heldCount > 0 ? <small className="muted factory-pause-meta">
            {status.pausedSince ? t("factory.header.since", { age: age(status.pausedSince, Date.now()) }) : null}
            {status.pausedSince && status.heldCount > 0 ? " · " : null}
            {status.heldCount > 0 ? t("factory.header.held", { count: status.heldCount }) : null}
          </small> : null}
        </span>
        <button type="button" className="btn ghost sm" aria-busy={busy} disabled={disabled} onClick={activate}>{t("factory.header.resume")}</button>
      </div> : null}
      {!status?.paused && status?.hold?.reason === "quiet-hours" && <div className="card row wrap factory-pause-banner" role="status">
        <Icon name="pause" /><span className="grow">{t("board.banner.quiet", { time: holdTime(status.hold.until) })}</span>
      </div>}
      {writeError ? <Banner tone="error">{writeError}</Banner> : null}
      {statusError ? <Banner tone="error" action={<Button variant="ghost" size="sm" onClick={refresh}>{t("factory.header.retry")}</Button>}>
        {t("factory.header.statusError", { error: statusError })}
      </Banner> : null}
    </>,
    refresh,
  };
}
