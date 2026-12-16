import { boardLimitsView } from "./board-limits-fixtures";

export function fakeBoardLimits(scenario, changed) {
  let limits = boardLimitsView(scenario);
  window.__limitsRequests = [];
  window.__setBoardLimits = (view) => {
    limits = view;
    changed();
  };
  return {
    read: () => limits,
  };
}
