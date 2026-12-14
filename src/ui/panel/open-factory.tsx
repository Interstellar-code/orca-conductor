import { useState } from "react";
import { Button } from "../kit";
import { call } from "../orca";

export function OpenFactory() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await call("openBoard");
      if (!result.ok) setError(result.error.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  return <><Button disabled={busy} onClick={() => void open()}>Open Factory Board</Button>
    {error && <span role="alert">{error}</span>}</>;
}
