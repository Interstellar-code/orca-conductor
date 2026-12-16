import { boardCapacityFixture } from "./board-capacity-fixtures";

export function fakeBoardCapacity(scenario, fixture, params) {
  const requests = window.__capacityRequests = [];
  return (input) => {
    requests.push(input);
    if (scenario === "slots-unavailable" || scenario === "waiting-unavailable") throw new Error("Capacity unavailable.");
    const { projects, summary } = fixture;
    const partial = params.get("capacityMax") === "partial";
    const view = (project) => boardCapacityFixture(scenario, project, projects, summary.inFlight, partial);
    if (input.allProjects) return projects.map(view);
    const project = projects.find(({ projectId }) => projectId === input.projectId);
    if (!project) throw new Error("Project not found.");
    return view(project);
  };
}
