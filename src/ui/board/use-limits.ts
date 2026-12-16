import { createContext } from "react";
import { readLimits, type LimitsRead } from "../limits/data";
import { call } from "../orca";
import { usePolled } from "../panel/use-polled";

const load = () => readLimits(() => call("limits"));
export const BoardLimitsContext = createContext<{ value: LimitsRead | null; retry(): void } | null>(null);

export function useBoardLimits() {
  return usePolled("board-limits", load, 30_000);
}
