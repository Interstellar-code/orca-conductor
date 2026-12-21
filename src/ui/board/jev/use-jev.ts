import { useCallback, useEffect, useRef, useState } from "react";
import { onChanged } from "../../orca";
import { jevStatus, type JevStatus } from "./data";
import { jevLive } from "./model";

interface Read {
  projectId: string;
  status: JevStatus | null;
}

export function useJev(projectId: string | undefined) {
  const [read, setRead] = useState<Read>();
  const latest = useRef(0);
  const retry = useCallback(() => {
    const request = ++latest.current;
    setRead(undefined);
    if (!projectId) return;
    void jevStatus(projectId).then(reply => {
      if (request === latest.current) setRead({ projectId, status: "kind" in reply ? null : reply });
    }, () => {
      if (request === latest.current) setRead({ projectId, status: null });
    });
  }, [projectId]);

  useEffect(() => {
    const unsubscribe = onChanged(retry);
    retry();
    return () => { latest.current++; unsubscribe(); };
  }, [retry]);

  const status = read && read.projectId === projectId ? read.status : undefined;
  return { status, live: jevLive(status), loading: status === undefined, error: status === null, retry };
}
