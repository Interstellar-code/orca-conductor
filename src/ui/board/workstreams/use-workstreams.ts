import { useEffect, useRef } from "react";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function useWorkstreams(projectId: string | null, refreshKey: number) {
  const result = usePolled(projectId, async () => {
    const selector = { projectId: projectId! };
    const [flows, live, settings, capacity] = await Promise.allSettled([call("flows", selector), call("workstreams", selector), call("factorySettings", selector), call("capacity", selector)]);
    if (flows.status === "rejected") throw new Error(message(flows.reason));
    if (!flows.value.ok) throw new Error(flows.value.error.message);
    if (live.status === "rejected") throw new Error(message(live.reason));
    const settingsValue = settings.status === "fulfilled" && settings.value.ok ? settings.value : null;
    const settingsError = settings.status === "rejected" ? message(settings.reason) : settings.value.ok ? null : settings.value.error.message;
    const teams = await call("teamFiles", { root: flows.value.root }).then((value) => ({ value, error: null }), (error: unknown) => ({ value: [], error: message(error) }));
    return { flows: flows.value, live: live.value, settings: settingsValue, settingsError, teams: teams.value, teamsError: teams.error, capacity: capacity.status === "fulfilled" && !Array.isArray(capacity.value) ? capacity.value : null, capacityError: capacity.status === "rejected" };
  }, 15_000);
  const last = useRef(refreshKey);
  useEffect(() => { if (last.current !== refreshKey) { last.current = refreshKey; result.retry(); } }, [refreshKey, result.retry]);
  return { ...result, loading: !!projectId && !result.value && !result.error };
}
