interface Rect { x: number; y: number; width: number; height: number }
interface FlowGroup { id: string; shared?: boolean; teams: { name: string }[] }
interface FlowEdge { id: string; from: string; to: string; kind: string }
interface FlowInput { groups: FlowGroup[]; edges: FlowEdge[]; directRuns?: { id: string }[]; errors?: { directRuns?: string | null } }
interface FlowPath { d: string; label: { x: number; y: number }; midpoint: { x: number; y: number } }

export const groupKey = (group: Pick<FlowGroup, "id" | "shared">) => JSON.stringify([!!group.shared, group.id]);
export const DIRECT_RUNS = "direct";
/** The arrow from the conductor to a direct run's card. */
export const directEdgeId = (runId: string) => `direct:${runId}`;
export const hasDirectRuns = (view: FlowInput) => !!view.directRuns?.length || view.errors?.directRuns != null;

export function hasGroup(view: FlowInput, key: string) {
  return key === DIRECT_RUNS ? hasDirectRuns(view) : view.groups.some((group) => groupKey(group) === key);
}

function curve(x1: number, y1: number, x2: number, y2: number): FlowPath {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  return { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, label: { x: mx, y: my - 6 }, midpoint: { x: mx, y: my } };
}

export function layoutFlow(view: FlowInput, { directErrorHeight = 54, teamNoticeHeight = 34, automationHeight = 70, filter, jev }: {
  jev?: boolean;
  directErrorHeight?: number; teamNoticeHeight?: number; automationHeight?: number; filter?: string;
} = {}) {
  const selected = filter && hasGroup(view, filter) ? filter : undefined;
  const groups: { id: string; y: number }[] = [];
  const teams: (Rect & { name: string; groupId: string })[] = [];
  let nextY = 0;
  for (const group of view.groups) {
    if (!group.teams.length) continue;
    const id = groupKey(group);
    if (selected && selected !== id) continue;
    groups.push({ id, y: nextY });
    for (const [index, team] of group.teams.entries()) {
      teams.push({ name: team.name, groupId: id, x: 906, y: nextY + 22 + 62 * index, width: 394, height: 54 });
    }
    nextY += 22 + 62 * (group.teams.length - 1) + 54 + 10;
  }
  const automationOffset = 234;
  const height = Math.max(436, nextY ? nextY - 8 : 0, 2 * (automationOffset - 100 + automationHeight));
  const top = height / 2 - 100;
  const nodes = {
    github: { x: 0, y: top - 48, width: 230, height: 54 },
    manual: { x: 0, y: top + 28, width: 230, height: 54 },
    you: { x: 0, y: top + 182, width: 230, height: 54 },
    conductor: { x: 485, y: top, width: 230, height: 200 },
    automation: { x: 485, y: top + automationOffset, width: 230, height: automationHeight },
  };
  const runs = view.directRuns;
  const showDirect = (!selected || selected === DIRECT_RUNS) && hasDirectRuns(view);
  // Appended runs do not move the factory nodes; their arrows share the conductor's right side with the team arrows.
  const directY = selected === DIRECT_RUNS ? 0 : Math.max(nextY, 22 + teamNoticeHeight + 10);
  const cards = showDirect ? runs?.slice(0, 4).map((run, index) => ({ id: run.id, x: 906, y: directY + 22 + 62 * index, width: 394, height: 54 })) ?? [] : [];
  const paths: Record<string, FlowPath> = {};
  const teamById = new Map(teams.map((team) => [`team:${team.name}`, team]));
  const teamArrows = view.edges.flatMap((edge) => {
    const outgoing = edge.from === "conductor";
    const team = teamById.get(outgoing ? edge.to : edge.from);
    if (!team || (!outgoing && edge.to !== "conductor")) return [];
    return [{ id: edge.id, outgoing, y: team.y + 27 }];
  });
  const right = [...teamArrows, ...cards.map((card) => ({ id: directEdgeId(card.id), outgoing: true, y: card.y + 27 }))]
    .sort((a, b) => a.y - b.y || Number(b.outgoing) - Number(a.outgoing) || a.id.localeCompare(b.id));
  for (let first = 0; first < right.length;) {
    let end = first + 1;
    while (end < right.length && right[end].y === right[first].y) end++;
    const step = Math.min(16, 40 / Math.max(1, end - first - 1));
    for (let i = first; i < end; i++) right[i].y += (i - first - (end - first - 1) / 2) * step;
    first = end;
  }
  const samplePorts = [32, 46, 64, 88, 110, 144, 172];
  right.forEach(({ id, outgoing, y }, index) => {
    const port = top + (right.length === 7 ? samplePorts[index] : right.length === 1 ? 100 : 30 + 140 * index / (right.length - 1));
    paths[id] = outgoing ? curve(715, port, 900, y) : curve(906, y, 721, port);
  });
  for (const edge of view.edges) {
    switch (edge.kind) {
      case "issues": paths[edge.id] = curve(230, top - 21, 479, top + 42); break;
      case "requests": paths[edge.id] = curve(230, top + 55, 479, top + 78); break;
      case "waiting": paths[edge.id] = curve(485, top + 132, 236, top + 201); break;
      case "approved": paths[edge.id] = curve(230, top + 219, 479, top + 168); break;
      case "tick": paths[edge.id] = { d: `M600,${top + 232} L600,${top + 206}`, label: { x: 608, y: top + 222 }, midpoint: { x: 600, y: top + 219 } }; break;
    }
  }
  const factory = { width: 1300, height, nodes, groups, teams, paths,
    ...(jev && { jev: { x: 390, y: top - 112, width: 58, height: 58 } }) };
  if (!showDirect) return { ...factory, direct: null };

  const hasError = view.errors?.directRuns != null;
  const y = directY;
  let bottom = y + 22 + 62 * cards.length;
  const moreY = runs && runs.length > cards.length ? bottom : null;
  if (moreY !== null) bottom += 28;
  const errorY = hasError ? bottom : null;
  bottom += errorY !== null ? directErrorHeight : moreY !== null ? -6 : -8;
  return { ...factory, height: Math.max(height, bottom), direct: { y, cards, moreY, errorY } };
}
