import { useState } from "react";
import { t } from "../i18n";
import { Button } from "../kit";
import { call } from "../orca";

export function OpenFactory({ activityProject }: { activityProject?: string } = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await call("openBoard", activityProject ? { projectId: activityProject, route: { tab: "activity" } } : undefined);
      if (!result.ok) setError(result.error.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  return <><Button disabled={busy} variant={activityProject ? "ghost" : undefined} size={activityProject ? "sm" : undefined}
    onClick={() => void open()}>{activityProject ? t("overview.openActivity") : "Open Factory Board"}</Button>
    {error && <span role="alert">{error}</span>}</>;
}
