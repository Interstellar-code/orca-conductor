import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillsView } from "../../../shared/skills";
import { teamTitle } from "../../../shared/team";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function useWorkstreams(projectId: string | null, refreshKey: number) {
  const [skills, setSkills] = useState<{ projectId: string; view: SkillsView | null }>();
  const pendingSkills = useRef<AbortSignal | null>(null);
  const result = usePolled(projectId, async (signal) => {
    const selector = { projectId: projectId! };
    // Share refreshes with the canvas, without waiting for the optional inventory.
    if (pendingSkills.current !== signal) {
      pendingSkills.current = signal;
      void call("skills", selector).then(
        view => { if (!signal.aborted) setSkills({ ...selector, view }); },
        () => { if (!signal.aborted) setSkills({ ...selector, view: null }); },
      ).finally(() => { if (pendingSkills.current === signal) pendingSkills.current = null; });
    }
    const [flows, live, settings, presets] = await Promise.allSettled([call("flows", selector), call("workstreams", selector), call("factorySettings", selector), call("presets")]);
    if (flows.status === "rejected") throw new Error(message(flows.reason));
    if (!flows.value.ok) throw new Error(flows.value.error.message);
    if (live.status === "rejected") throw new Error(message(live.reason));
    const settingsValue = settings.status === "fulfilled" && settings.value.ok ? settings.value : null;
    const settingsError = settings.status === "rejected" ? message(settings.reason) : settings.value.ok ? null : settings.value.error.message;
    const teams = await call("teamFiles", { root: flows.value.root }).then((value) => ({ value, error: null }), (error: unknown) => ({ value: [], error: message(error) }));
    const stageTeams = [
      ...teams.value.map(({ file, title, team }) => team
        ? { source: "file" as const, file, name: title, lead: team.lead, roles: team.roles }
        : { source: "file" as const, file, name: title }),
      ...(presets.status === "fulfilled" ? presets.value.map(({ id, team }) => ({ source: "preset" as const, id, name: teamTitle(team), lead: team.lead, roles: team.roles })) : []),
    ];
    const presetsError = presets.status === "rejected" ? message(presets.reason) : null;
    return { flows: flows.value, live: live.value, settings: settingsValue, settingsError, teams: teams.value, teamsError: teams.error, presetsError, stageTeams };
  }, 15_000);
  // A canvas error keeps its last good data without freezing the independently read waiting reasons.
  const capacityRead = usePolled(projectId, () => call("capacity", { projectId: projectId! }), 15_000);
  const retry = useCallback(() => { result.retry(); capacityRead.retry(); }, [result.retry, capacityRead.retry]);
  const last = useRef(refreshKey);
  useEffect(() => { if (last.current !== refreshKey) { last.current = refreshKey; retry(); } }, [refreshKey, retry]);
  return {
    value: result.value,
    skills: skills?.projectId === projectId ? skills.view : null,
    error: result.error,
    capacity: capacityRead.error === null && !Array.isArray(capacityRead.value) ? capacityRead.value : null,
    capacityError: capacityRead.error !== null,
    loading: !!projectId && !result.value && !result.error,
    retry,
  };
}
