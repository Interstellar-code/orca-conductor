import { useEffect, useRef } from "react";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function useWorkstreams(projectId: string | null, refreshKey: number) {
  const result = usePolled(projectId, async () => {
    const selector = { projectId: projectId! };
    const [flows, live, settings, capacity] = await Promise.allSettled([call("flows", selector), call("workstreams", selector), call("factorySettings", selector), call("capacity", selector)]);
    const capacityValue = capacity.status === "fulfilled" && !Array.isArray(capacity.value) ? capacity.value : null;
    const capacityError = capacity.status === "rejected";
    const failure = (error: string) => ({ value: null, error, capacity: capacityValue, capacityError });
    if (flows.status === "rejected") return failure(message(flows.reason));
    if (!flows.value.ok) return failure(flows.value.error.message);
    if (live.status === "rejected") return failure(message(live.reason));
    const settingsValue = settings.status === "fulfilled" && settings.value.ok ? settings.value : null;
    const settingsError = settings.status === "rejected" ? message(settings.reason) : settings.value.ok ? null : settings.value.error.message;
    const teams = await call("teamFiles", { root: flows.value.root }).then((value) => ({ value, error: null }), (error: unknown) => ({ value: [], error: message(error) }));
    return {
      value: { flows: flows.value, live: live.value, settings: settingsValue, settingsError, teams: teams.value, teamsError: teams.error },
      error: null, capacity: capacityValue, capacityError,
    };
  }, 15_000);
  const last = useRef(refreshKey);
  useEffect(() => { if (last.current !== refreshKey) { last.current = refreshKey; result.retry(); } }, [refreshKey, result.retry]);
  return {
    value: result.value?.value ?? null,
    error: result.error ?? result.value?.error ?? null,
    capacity: result.value?.capacity ?? null,
    capacityError: result.value?.capacityError ?? false,
    loading: !!projectId && !result.value && !result.error,
    retry: result.retry,
  };
}
