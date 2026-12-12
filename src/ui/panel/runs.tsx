import { useRef, useState } from "react";
import { t } from "../i18n";
import { Empty, Field, SectionHeader } from "../kit";
import { PinnedRun } from "./pinned-run";
import { StartCard, type LaunchIdentity } from "./start-card";
import type { TabProps, UseTabBadge } from "./tabs";

export const useRunsBadge: UseTabBadge = () => null;

type Workspace = { workspaceId: string | null; path: string | null };
const inWorkspace = (a: Workspace | null, b: Workspace | null) => {
  if (!a || !b) return a === b;
  if (a.workspaceId !== null && b.workspaceId !== null) return a.workspaceId === b.workspaceId;
  return a.path !== null && a.path === b.path;
};

interface RunPin {
  launch: LaunchIdentity;
  /** The source workspace, while waiting for focus to follow New worktree. */
  source: Workspace | null;
  seen: boolean;
}

export function RunsTab({ scope, state, refresh, hint, hintId, consumeHint }: TabProps) {
  const focused = scope.ready ? state.focused : null;
  const focus = useRef<{ workspace: Workspace | null; generation: number }>({ workspace: null, generation: 0 });
  if (scope.ready && !inWorkspace(focused, focus.current.workspace)) {
    focus.current = { workspace: focused, generation: focus.current.generation + 1 };
  }
  const origin = focus.current;
  const [pin, setPin] = useState<RunPin | null>(null);
  const openLeads = state.leads.filter((lead) => !lead.ended);
  const localLeads = focused ? openLeads.filter((lead) => inWorkspace(focused, lead)) : [];
  const pinnedLead = pin ? openLeads.find((lead) => lead.terminalId === pin.launch.terminalId) : undefined;
  const atDestination = Boolean(pin && inWorkspace(focused, pin.launch));
  const pinValid = Boolean(pin && (atDestination || (pin.source && inWorkspace(focused, pin.source))) && (!pin.seen || pinnedLead));
  if (scope.ready && pin) {
    if (!pinValid) setPin(null);
    else if ((atDestination && pin.source) || (pinnedLead && !pin.seen)) {
      setPin({ ...pin, source: atDestination ? null : pin.source, seen: pin.seen || !!pinnedLead });
    }
  }
  const lead = pinValid ? pinnedLead : localLeads[0];
  if (!scope.ready) return null;

  const onLaunched = (launch: LaunchIdentity) => {
    const latest = focus.current;
    const moved = latest.generation - origin.generation;
    if (moved === 0 || (moved === 1 && inWorkspace(latest.workspace, launch))) {
      setPin({ launch, source: inWorkspace(latest.workspace, launch) ? null : origin.workspace, seen: false });
    }
    refresh();
  };

  return (
    <div className="stack sidebar-runs">
      <StartCard key={focused?.path ?? focused?.workspaceId ?? "no-workspace"} focused={focused} presets={state.presets} onLaunched={onLaunched}
        hintId={hint === "start-run" ? hintId : null} consumeHint={consumeHint} />
      {!scope.allProjects && scope.projectId === null ? <Empty icon="folder">{t("app.noFocusedProject")}</Empty> : (
        <section className="stack" aria-label={t("runs.workspace")}>
          <SectionHeader label={t("runs.workspace")} />
          {localLeads.length > 1 ? <Field label={t("runs.pinned.picker")}>
            <select className="select" value={lead?.terminalId ?? ""} onChange={(event) => {
              const selected = localLeads.find((entry) => entry.terminalId === event.target.value);
              if (selected) setPin({ launch: { terminalId: selected.terminalId, workspaceId: selected.workspaceId, path: selected.path }, source: null, seen: true });
            }}>
              {!localLeads.some((entry) => entry.terminalId === lead?.terminalId) ? <option value={lead?.terminalId ?? ""} disabled>{lead?.teamTitle ?? t("runs.locating")}</option> : null}
              {localLeads.map((entry) => <option key={entry.terminalId} value={entry.terminalId}>{entry.run?.title ?? entry.teamTitle}</option>)}
            </select>
          </Field> : null}
          {lead ? <PinnedRun key={lead.terminalId} lead={lead} refresh={refresh} onEnd={() => setPin(null)} />
            : <Empty icon="users">{t(pinValid ? "runs.locating" : "runs.pinned.empty")}</Empty>}
        </section>
      )}
    </div>
  );
}
