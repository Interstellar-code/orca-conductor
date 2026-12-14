// The team files of the focused checkout, for the Teams and Start tabs. The team editor's edits reach the file when the
// user saves it in Orca, so the list is read again: every few seconds while the panel is visible, every 15 seconds
// otherwise, and when it gets focus. A team renamed or changed in the editor shows here once it is saved.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Team } from "../../shared/team";
import { call } from "../orca";

export type TeamFileEntry = { file: string; title: string; team: Team | null; errors: string[] };

const RELOAD = "conductor:team-files";

/** Reads the team files again now, wherever they are shown; the panel's refresh button calls it. */
export function reloadTeamFiles(): void {
  window.dispatchEvent(new Event(RELOAD));
}

export function useTeamFiles(root: string | null | undefined, intervalMs = 3000, hiddenIntervalMs = 15_000) {
  const [result, setResult] = useState<{ root: string; files: TeamFileEntry[] | null; error: string | null } | null>(null);
  const load = useRef<(() => void) | null>(null);
  const reload = useCallback(() => load.current?.(), []);
  useEffect(() => {
    setResult(null);
    if (!root) return;
    let active = true;
    let requested = 0;
    let published = 0;
    let shown = "";
    const read = () => {
      const sequence = ++requested;
      const publish = (files: TeamFileEntry[] | null, error: string | null) => {
        if (!active || sequence < published) return;
        published = sequence;
        const text = JSON.stringify(files ?? error);
        if (text === shown) return;
        shown = text;
        setResult({ root, files, error });
      };
      void call("teamFiles", { root }).then(
        (files) => publish(files, null),
        (reason: unknown) => publish(null, reason instanceof Error ? reason.message : String(reason)),
      );
    };
    load.current = read;
    read();
    // Often while the panel can be seen; now and then otherwise, since a frame may report itself hidden while shown.
    let last = Date.now();
    const tick = () => {
      const every = document.visibilityState === "visible" ? intervalMs : hiddenIntervalMs;
      if (Date.now() - last < every) return;
      last = Date.now();
      read();
    };
    const now = () => {
      last = Date.now();
      read();
    };
    const timer = setInterval(tick, Math.min(intervalMs, 1000));
    window.addEventListener("focus", now);
    window.addEventListener(RELOAD, now);
    const onVisible = () => {
      if (document.visibilityState === "visible") now();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      load.current = null;
      clearInterval(timer);
      window.removeEventListener("focus", now);
      window.removeEventListener(RELOAD, now);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [root, intervalMs, hiddenIntervalMs]);
  const current = result?.root === root ? result : null;
  return { files: current?.files ?? null, error: current?.error ?? null, reload };
}
