import { useEffect, type ReactNode } from "react";
import { usePolled } from "../../panel/use-polled";

export function useSettingsRead<T>(projectId: string, read: () => Promise<T>) {
  const result = usePolled(projectId, read, 15_000);
  const { retry } = result;
  useEffect(() => {
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [retry]);
  return result;
}

export function ReadError({ children, retry }: { children: ReactNode; retry: () => void }) {
  return <div className="bs-alert" role="alert"><div>{children}</div><button type="button" className="btn sm" onClick={retry}>Retry</button></div>;
}
