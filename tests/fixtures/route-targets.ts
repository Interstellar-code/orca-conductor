import type { RouteTargetOption } from "../../src/shared/routing";

export const routeTargetsByProject: Readonly<Record<string, readonly RouteTargetOption[]>> = {
  "factory-demo": [
    { workstream: "development", block: null, title: "Development" },
    { workstream: "development", block: "plan", title: "Development › Planning" },
    { workstream: "support", block: null, title: "Support" },
    { workstream: "support", block: "tri", title: "Support › Triage" },
    { workstream: "support", block: "ui", title: "Support › UI fix" },
  ],
  "docs-demo": [
    { workstream: "docs", block: null, title: "Docs" },
    { workstream: "docs", block: "write", title: "Docs › Write" },
  ],
};
