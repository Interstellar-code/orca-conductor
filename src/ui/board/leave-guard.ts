import { createContext, useContext, useLayoutEffect } from "react";

export interface LeaveGuard {
  dirty: boolean;
  message: string;
  onDiscard?: () => void | false | Promise<void | false>;
}

export type LeaveChoice = "keep-editing" | "discard";

// The shell registers the active tab's guard and provides the confirmation UI.
export const LeaveGuardContext = createContext<((guard: LeaveGuard) => () => void) | null>(null);

export function useLeaveGuard(dirty: boolean, message: string, onDiscard?: LeaveGuard["onDiscard"]): void {
  const register = useContext(LeaveGuardContext);
  if (!register) throw new Error("useLeaveGuard requires a board leave guard provider");
  useLayoutEffect(() => {
    if (dirty) return register({ dirty, message, onDiscard });
  }, [dirty, message, onDiscard, register]);
}

export async function requestMove(
  guard: LeaveGuard | null,
  confirm: (message: string) => Promise<LeaveChoice>,
  move: () => void,
): Promise<void> {
  if (guard?.dirty) {
    if (await confirm(guard.message) !== "discard") return;
    if (await guard.onDiscard?.() === false) return;
  }
  move();
}
