import { describe, expect, it } from "vitest";
import { layoutFlow } from "../src/ui/board/overview/flow-layout";
import { mixOn } from "../src/ui/board/overview/flow-tokens";
import { countText } from "../src/ui/board/overview/flow-nodes";
import type { BoardOverviewView } from "../src/shared/board-views";

const sample = {
  groups: [
    { id: "dev", teams: [{ name: "a" }, { name: "b" }] },
    { id: "support", teams: [{ name: "c" }, { name: "d" }] },
    { id: "shared", teams: [{ name: "e" }, { name: "f" }] },
  ],
  edges: [
    { id: "intake-github", from: "github", to: "conductor", kind: "issues" },
    { id: "to-you", from: "conductor", to: "you", kind: "waiting" },
    { id: "tick", from: "automation", to: "conductor", kind: "tick" },
  ],
};

describe("layoutFlow", () => {
  it("reproduces the sample positions and arrow paths", () => {
    const layout = layoutFlow(sample);
    expect(layout.height).toBe(436);
    expect(layout.groups.map((group) => group.y)).toEqual([0, 148, 296]);
    expect(layout.teams.map((team) => team.y)).toEqual([22, 84, 170, 232, 318, 380]);
    expect(layout.nodes.conductor).toEqual({ x: 485, y: 118, width: 230, height: 200 });
    expect(layout.paths["intake-github"].d).toBe("M230,97 C354.5,97 354.5,160 479,160");
    expect(layout.paths["to-you"].d).toBe("M485,250 C360.5,250 360.5,319 236,319");
    expect(layout.paths.tick).toEqual({ d: "M600,350 L600,324", label: { x: 608, y: 340 }, midpoint: { x: 600, y: 337 } });
    expect(layout.paths["intake-github"].midpoint).toEqual({ x: 354.5, y: 128.5 });
  });

  it("distinguishes a workstream named shared from the shared team group", () => {
    const layout = layoutFlow({ groups: [
      { id: "shared", shared: false, teams: [{ name: "workstream-team" }] },
      { id: "shared", shared: true, teams: [{ name: "shared-team" }] },
    ], edges: [] });
    expect(layout.groups[0].id).not.toBe(layout.groups[1].id);
    expect(layout.teams.map((team) => team.groupId)).toEqual(layout.groups.map((group) => group.id));
  });

  it("marks every sampled event count as a lower bound when the scan is truncated", () => {
    const view = { errors: { events: null }, truncated: true } as BoardOverviewView;
    expect(countText(view, 12)).toBe("12+");
    expect(countText(view, 0)).toBe("0+");
  });

  it("grows for twelve teams without overlapping cards and keeps the conductor centered", () => {
    const groups = Array.from({ length: 4 }, (_, g) => ({ id: String(g), teams: Array.from({ length: 3 }, (_, t) => ({ name: `${g}-${t}` })) }));
    const layout = layoutFlow({ groups, edges: [] });
    expect(layout.height).toBe(832);
    expect(layout.nodes.conductor.y).toBe(316);
    expect(layout.teams.every((team, i, all) => i === 0 || all[i - 1].y + all[i - 1].height <= team.y)).toBe(true);
    expect(layout.nodes.automation.y + layout.nodes.automation.height).toBeLessThanOrEqual(layout.height);
  });

  it("retains the central and left nodes without teams", () => {
    const layout = layoutFlow({ groups: [], edges: [] });
    expect(layout.height).toBe(436);
    expect(Object.keys(layout.nodes)).toEqual(["github", "manual", "you", "conductor", "automation"]);
    expect(layout.teams).toEqual([]);
    expect(layout.groups).toEqual([]);
  });

  it("orders team ports by the other endpoint even when edges arrive out of order", () => {
    const edges = [
      { id: "f", from: "conductor", to: "team:f", kind: "start" },
      { id: "a", from: "conductor", to: "team:a", kind: "start" },
      { id: "c", from: "team:c", to: "conductor", kind: "done" },
    ];
    const { paths } = layoutFlow({ ...sample, edges });
    expect(paths.a.d).toBe("M715,148 C807.5,148 807.5,49 900,49");
    expect(paths.c.d).toBe("M906,197 C813.5,197 813.5,218 721,218");
    expect(paths.f.d).toBe("M715,288 C807.5,288 807.5,407 900,407");
  });

  it("separates multiple arrows at a team and uses the seven sample ports", () => {
    const edges = [
      ...["a", "b", "c", "d", "e", "f"].map((name) => ({ id: name, from: "conductor", to: `team:${name}`, kind: "start" })),
      { id: "return-a", from: "team:a", to: "conductor", kind: "done" },
    ];
    const { paths } = layoutFlow({ ...sample, edges });
    expect(paths.a.d).toBe("M715,150 C807.5,150 807.5,41 900,41");
    expect(paths["return-a"].d).toBe("M906,57 C813.5,57 813.5,164 721,164");
    expect(paths.f.d).toBe("M715,290 C807.5,290 807.5,407 900,407");
  });

  it("builds CSS color mixes without altering the inputs", () => {
    expect(mixOn("#60a5fa", 35, "var(--border)")).toBe("color-mix(in srgb, #60a5fa 35%, var(--border))");
  });
});
