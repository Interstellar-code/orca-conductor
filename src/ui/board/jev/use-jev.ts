import { useCallback, useEffect, useRef, useState } from "react";
import type { FactorySettings } from "../../../shared/factory-settings";
import { onSidebarChanged } from "../../panel/changed";
import { jevStatus, type JevStatus } from "./data";
import { jevLive } from "./model";

interface Read {
  projectId: string;
  status: JevStatus | null;
}

export function useJev(projectId: string | undefined, settings?: FactorySettings | null) {
  const [read, setRead] = useState<Read>();
  const latest = useRef(0);
  const refresh = useCallback(() => {
    const request = ++latest.current;
    if (!projectId) return;
    void jevStatus(projectId).then(reply => {
      if (request === latest.current) setRead({ projectId, status: "kind" in reply ? null : reply });
    }, () => {
      if (request === latest.current) setRead({ projectId, status: null });
    });
  }, [projectId]);

  const retry = useCallback(() => {
    setRead(undefined);
    refresh();
  }, [refresh]);

  useEffect(() => {
    const unsubscribe = onSidebarChanged(refresh);
    retry();
    return () => { latest.current++; unsubscribe(); };
  }, [refresh, retry]);

  const current = read && read.projectId === projectId ? read.status : undefined;
  // Settings coalesces changes, while a connection change invalidates live controls immediately.
  // null means the Settings reader already shows its own error and Retry, not a pending connection.
  const mismatch = current && settings && (current.enabled !== (settings.jev?.enabled === true)
    || current.model !== (settings.jev?.model?.trim() || undefined));
  const status = current && (settings === null || mismatch) ? undefined : current;
  return { status, live: jevLive(status), loading: settings !== null && status === undefined, error: status === null, retry };
}
