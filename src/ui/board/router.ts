import { normalizeBoardRoute, type BoardRoute, type BoardTab } from "../../shared/board-views";

export interface BoardState<Snapshot = unknown> {
  route: BoardRoute;
  back: { from: BoardTab; route: BoardRoute; snapshot: Snapshot } | null;
}

export type BoardAction<Snapshot = unknown> =
  | ({ type: "go"; route: BoardRoute } & ({ from: BoardTab; snapshot: Snapshot } | { from?: undefined }))
  | { type: "tab"; tab: BoardTab }
  | { type: "back" };

// The shell owns per-tab view state; Back returns the saved value for it to restore.
interface BoardMove<Snapshot> {
  state: BoardState<Snapshot>;
  restore?: { tab: BoardTab; snapshot: Snapshot };
}

export function reduce<Snapshot>(state: BoardState<Snapshot>, action: BoardAction<NoInfer<Snapshot>>): BoardMove<Snapshot> {
  switch (action.type) {
    case "go": {
      const route = normalizeBoardRoute(action.route);
      const digestMove = state.route.tab === "activity" && route.tab === "activity" && state.route.digest !== route.digest;
      const back = action.from === state.route.tab && (action.from !== route.tab || digestMove)
        ? { from: action.from, route: state.route, snapshot: action.snapshot }
        : null;
      return { state: { route, back } };
    }
    case "tab":
      return { state: { route: { tab: action.tab }, back: null } };
    case "back": {
      if (!state.back) return { state };
      const { from, route, snapshot } = state.back;
      return { state: { route, back: null }, restore: { tab: from, snapshot } };
    }
  }
}
