import { boardCapacityFixture, capacityExtraWorkstreams } from "./board-capacity-fixtures";

/** @param {string} scenario @param {import("../src/shared/views").WorkstreamsView} live @returns {import("../src/shared/views").WorkstreamsView} */
export function fakeCapacityWorkstreams(scenario, live) {
  if (scenario === "capacity-no-workstreams") return { ...live, workstreams: [], teams: [] };
  if (scenario !== "capacity-long-text") return live;
  const template = live.workstreams.find(({ id }) => id === "docs");
  return { ...live, workstreams: [...live.workstreams, ...capacityExtraWorkstreams.map(({ id, name }) => ({
    ...template, id, name, digest: `fixture-${id}`,
    summary: { stages: 0, decisions: 0, commands: 0, gates: 0, inFlight: 0 }, blocks: [], problems: [], running: [],
  }))] };
}

export function fakeBoardCapacity(scenario, fixture, params) {
  const requests = window.__capacityRequests = [];
  return (input) => {
    requests.push(input);
    if (scenario === "slots-unavailable" || scenario === "waiting-unavailable" || ((scenario === "capacity" || scenario.startsWith("capacity-")) && params.get("capacityMax") === "unavailable")) throw new Error("Capacity unavailable.");
    const { projects, summary } = fixture;
    const partial = params.get("capacityMax") === "partial";
    const view = (project) => boardCapacityFixture(scenario, project, projects, summary.inFlight, partial);
    if (input.allProjects) return projects.map(view);
    const project = projects.find(({ projectId }) => projectId === input.projectId);
    if (!project) throw new Error("Project not found.");
    return view(project);
  };
}
