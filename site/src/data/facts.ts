/** Lists that a page shows and a check compares. Prose lives in src/content/pages. */

/** The eight teams that ship with the plugin (README, "Preset teams"). */
export const TEAMS: { id: string; text: string }[] = [
  { id: "plan-review", text: "Drafts a plan, then has a separate reviewer challenge it." },
  { id: "plan-build", text: "Builds an accepted plan, with a review and a test pass." },
  { id: "qa-live", text: "Checks the change live and records the evidence." },
  { id: "release", text: "Runs the release steps in order and stops on any failure." },
  { id: "bug-triage", text: "Finds the cause and size of a bug. It does not fix it." },
  { id: "bug-fix", text: "Fixes the bug, with a test that fails before the fix." },
  { id: "ui-polish", text: "Fixes UI bugs against the design." },
  { id: "docs-write", text: "Writes or updates docs to match the code as it is now." },
];

/** Shell commands, as in src/shared/client-help.ts. `usage` omits the leading `orca-conductor`. */
export const COMMANDS: { group: string; usage: string; text: string }[] = [
  { group: "Run a team", usage: 'start <path> "<request>"', text: "Start a team on a request. Add --team or --preset to choose one." },
  { group: "Run a team", usage: "wait <lead>", text: "Wait until the lead replies or needs you." },
  { group: "Run a team", usage: 'say <lead> "<message>"', text: "Answer the lead." },
  { group: "Run a team", usage: "report <run> --open", text: "Open the run report in Orca." },
  { group: "Feed the factory", usage: 'intake add "<title>"', text: "Queue a request." },
  { group: "Feed the factory", usage: "intake issues", text: "List GitHub issues you could send." },
  { group: "Feed the factory", usage: "intake send <n…>", text: "Add the factory label to open issues." },
  { group: "Feed the factory", usage: "routing test --label bug", text: "See where an item would go." },
  { group: "Decide", usage: "approvals", text: "List what waits for you." },
  { group: "Decide", usage: "approvals approve <card-id>", text: "Approve a card." },
  { group: "Decide", usage: 'approvals send-back <card-id> --note "…"', text: "Send it back with a reason." },
  { group: "Keep watch", usage: "factory status", text: "Running or paused, and how many items are held." },
  { group: "Keep watch", usage: "factory pause", text: "Stop new starts in this project." },
  { group: "Keep watch", usage: "events", text: "Read the event log." },
  { group: "Keep watch", usage: "limits", text: "List the model limits that are active on this machine." },
  { group: "Keep watch", usage: "digest", text: "Print the latest daily digest." },
];

/** The two routes of the included workstreams (src/shared/flow-presets.ts). */
export const ROUTES: {
  id: "development" | "support";
  steps: { name: string; note: string; gate: boolean; team?: string }[];
  otherTeams?: string[];
}[] = [
  {
    id: "development",
    steps: [
      { name: "Intake", note: "request or issue", gate: false },
      { name: "Planning", note: "plan-review", gate: false, team: "plan-review" },
      { name: "Plan check", note: "is it complete?", gate: false },
      { name: "Plan approval", note: "your gate", gate: true },
      { name: "Build", note: "plan-build", gate: false, team: "plan-build" },
      { name: "Tests pass?", note: "your command", gate: false },
      { name: "QA", note: "qa-live", gate: false, team: "qa-live" },
      { name: "Release gate", note: "your gate", gate: true },
      { name: "Release", note: "release", gate: false, team: "release" },
    ],
  },
  {
    id: "support",
    steps: [
      { name: "Intake", note: "issue", gate: false },
      { name: "Route", note: "code or UI?", gate: false },
      { name: "Triage", note: "bug-triage", gate: false, team: "bug-triage" },
      { name: "Fix", note: "bug-fix", gate: false, team: "bug-fix" },
      { name: "e2e passes?", note: "your command", gate: false },
      { name: "QA", note: "qa-live", gate: false, team: "qa-live" },
      { name: "Release gate", note: "your gate", gate: true },
    ],
    otherTeams: ["ui-polish"],
  },
];

/** Every command the Install page shows, in order. One entry per code block. */
export const INSTALL_COMMANDS: string[] = [
  "orca plugin install Interstellar-code/orca-conductor@install",
  "orca plugin update interstellar-code.conductor",
  "orca-conductor projects",
  "cd ~/code/app\norca-conductor workstreams install development\norca-conductor workstreams check development",
  'cd ~/code/app\norca-conductor intake add "Export reports to CSV" --kind feature\norca-conductor intake pending',
  'orca-conductor start ~/code/app --preset "Bug fix team" "Fix the flaky login test"',
];

/** The limits of the Gates page; defaults come from src/shared/factory-settings.ts and item-flow.ts. */
export const LIMITS: { name: string; text: string }[] = [
  { name: "Rework rounds", text: "2 by default, up to 5, and the first run counts as round 1. Past the limit, the item comes to you." },
  { name: "Time in a stage", text: "4 hours by default, then Conductor alerts you. The team keeps running." },
  { name: "Items at once", text: "Set one cap for the project, one per workstream and one per agent. The lowest wins." },
  { name: "Quiet hours", text: "Pick a window when no new stages start. Running teams finish." },
  { name: "Model limits", text: "Wait for the reset, or switch to the fallback you chose." },
  { name: "Pause", text: "One button stops new starts. Running teams finish their current stage." },
];

/** Equal to .conductor/factory.json of this repository. */
export const SETTINGS_SAMPLE = `{
  "version": 1,
  "intake": { "github": { "repository": "Interstellar-code/orca-conductor" } },
  "commands": [
    {
      "id": "unit", "name": "Unit tests",
      "line": "(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && npm test",
      "timeoutMinutes": 30, "scope": null
    },
    {
      "id": "e2e", "name": "UI tests",
      "line": "(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && npm run test:ui",
      "timeoutMinutes": 30, "scope": null
    },
    {
      "id": "release", "name": "Release checks",
      "line": "(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && (npm run typecheck && npm run build)",
      "timeoutMinutes": 20, "scope": null
    },
    {
      "id": "links", "name": "Link check",
      "line": "node scripts/check-links.mjs",
      "timeoutMinutes": 5, "scope": null
    },
    {
      "id": "demo", "name": "Demo app",
      "line": "(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && npm run demo",
      "timeoutMinutes": 120, "scope": null
    }
  ],
  "uitest": { "app": { "address": "http://127.0.0.1:47831/", "start": "demo", "waitSeconds": 300 } },
  "capacity": { "itemsInFlight": 4, "perWorkstream": { "development": 2, "support": 1, "docs": 1 } },
  "quietHours": { "enabled": true, "from": "22:00", "to": "07:00" }
}`;
