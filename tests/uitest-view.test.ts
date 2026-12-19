import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished } from "vitest";
import type { CapabilityCatalogView } from "../src/shared/capabilities";
import type { SkillsScan } from "../src/shared/skills";
import { UITEST_DEFAULTS, type UiTestSettings } from "../src/shared/uitest";
import { checkTesterChange, uiTestView } from "../src/worker/board-uitest";

const scan: SkillsScan = { scannedAt: "2026-12-17T10:00:00Z", cli: "ok", scanning: false, sharedSkillNames: [], entries: [],
  agents: { codex: { skills: "ok", mcp: "ok" } } };
const catalog: CapabilityCatalogView = {
  agents: [{ id: "codex", chat: true }],
  skills: [{ name: "browser", agents: ["codex"], source: "private source" }, { name: "docs", agents: [], source: "" }],
  mcp: [{ name: "driver", agents: ["codex"], summary: "click on a page" }],
};
const settings: UiTestSettings = { ...UITEST_DEFAULTS, testers: [
  { id: "browser", kind: "skill", on: true }, { id: "driver", kind: "mcp", on: true }, { id: "suite", kind: "command", on: false },
] };
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "uitest-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".conductor", "teams"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, uitest: settings }));
});

async function pickTesters(mode = "auto") {
  await writeFile(join(root, ".conductor", "teams", "Web.team.json"), JSON.stringify({ version: 1, mode, lead: { agent: "omp" },
    roles: [{ agent: "codex", name: "QA", ui: { on: true, testers: ["browser", "orca-browser"] } }] }));
}

it("uses team file titles, names-only candidates, agent lists and command labels", async () => {
  await pickTesters();
  const view = await uiTestView(root, settings, scan, catalog, { ok: true, root, projectId: "p", revision: "1", live: false,
    capabilities: { resultFile: false, runNow: false, runNowReason: "unauthorized" },
    commands: [{ id: "suite", name: "End to end", scope: null, line: "private command", timeoutMinutes: 5,
      options: { judge: "exit", resultFile: false }, last: null, running: null, usedBy: [] }] });
  expect(view.commands).toEqual([{ id: "suite", name: "End to end", kind: "terminal" }]);
  expect(view.skills).toEqual({ names: ["browser"] });
  expect(view.mcp).toEqual({ names: ["driver"] });
  expect(view.testers).toMatchObject([
    { name: "Orca browser", ref: "Comes with Orca · orca-cli skill", usedBy: ["Web › QA"], offered: true,
      note: "Nothing to install. The default for web apps." },
    { name: "Orca computer use", ref: "Comes with Orca · computer-use skill",
      note: "Needs Accessibility and Screen Recording permission for Orca on this Mac (System Settings › Privacy & Security). Conductor cannot check it." },
    { id: "browser", ref: "Settings › Skills", agents: ["codex"], usedBy: ["Web › QA"] },
    { id: "driver", ref: "orca mcp list", agents: ["codex"] },
    { id: "suite", ref: "Settings › Commands", name: "End to end", offered: false },
  ]);
  expect(JSON.stringify(view)).not.toContain("private");
});

it("keeps independent failures null and uses the catalogue only when MCP scanning is off", async () => {
  const off = { ...scan, agents: { codex: { skills: "unreadable", mcp: "off" } } } as const;
  expect(await uiTestView(root, settings, off, catalog, null)).toMatchObject({ skills: null, commands: null, mcp: { names: ["driver"] } });
  const failed = { ...scan, agents: { codex: { skills: "ok", mcp: "unreadable" } } } as const;
  expect(await uiTestView(root, settings, failed, catalog, null)).toMatchObject({ skills: { names: ["browser"] }, mcp: null });
  const absent = await uiTestView(root, UITEST_DEFAULTS, undefined, null, null);
  expect(absent).toMatchObject({ skills: null, mcp: null, commands: null });
  expect(absent.testers.map(t => t.id)).toEqual(["orca-browser", "orca-computer"]);
});

it("keeps manually marked and stale tools unknown when their lists cannot be read", async () => {
  const manual: UiTestSettings = { ...settings, testers: [...settings.testers, { id: "manual", kind: "skill", on: true }] };
  const failed: SkillsScan = { ...scan, agents: { codex: { skills: "unreadable", mcp: "off" } } };
  for (const view of [await uiTestView(root, manual, failed, catalog, null), await uiTestView(root, manual, undefined, null, null)]) {
    expect(view.testers.filter(t => t.kind === "skill" || t.kind === "mcp")).toMatchObject([
      { id: "browser", agents: [], unavailableFor: [] },
      { id: "driver", agents: [], unavailableFor: [] },
      { id: "manual", agents: [], unavailableFor: [] },
    ]);
    for (const tester of view.testers.filter(t => t.kind === "orca")) {
      expect(tester.agents).toContain("codex");
      expect(tester.unavailableFor).toEqual([]);
    }
  }
});

it("distinguishes confirmed negatives from unreadable agents and uncertain providers per tool", async () => {
  const ids = ["codex", "claude", "omp", "gemini", "pi"];
  const mixed: SkillsScan = { ...scan, agents: Object.fromEntries(ids.map(id => [id, {
    skills: id === "pi" ? "unreadable" : "ok", mcp: "ok",
  }])) };
  const view = await uiTestView(root, settings, mixed, {
    ...catalog, agents: ids.map(id => ({ id, chat: true })),
    skills: [{ name: "browser", source: "", agents: ["codex", "omp", "pi"], unknownFor: ["gemini"] }],
    unknownAgents: { skills: ["omp"], mcp: ["claude"] },
  }, null);
  expect(view.skills).toBeNull();
  expect(view.testers.find(t => t.id === "browser")).toMatchObject({ agents: ["codex"], unavailableFor: ["claude"] });
  expect(view.testers.find(t => t.id === "driver")).toMatchObject({ agents: ["codex"], unavailableFor: ["omp", "gemini", "pi"] });
});

it("keeps known uses and picker choices when a sibling team is malformed, then recovers after repair", async () => {
  await pickTesters("none");
  const file = join(root, ".conductor", "teams", "Broken.team.json");
  await writeFile(file, "{");
  const view = await uiTestView(root, settings, scan, catalog, null);
  expect(view.usageIncomplete).toBe(true);
  expect(view.testers.find(t => t.id === "browser")).toMatchObject({ offered: true, usedBy: ["Web › QA"] });
  expect(view.testers.find(t => t.id === "driver")).toMatchObject({ offered: true, agents: ["codex"], usedBy: [] });
  expect(view.skills).toEqual({ names: ["browser"] });
  const proposal = (value: UiTestSettings["testers"]) => ({ projectId: "p", revision: "rev", patches: [{ path: ["uitest", "testers"], value }] });
  const [browser, driver, command] = settings.testers;
  await checkTesterChange(root, proposal([...settings.testers, { id: "extra", kind: "skill", on: true }]));
  for (const change of [[], [{ ...driver, on: false }], [{ ...driver, kind: "skill" as const }]]) {
    await expect(checkTesterChange(root, proposal([browser, ...change, command]))).rejects.toThrow("Could not check which teams");
  }
  await writeFile(file, JSON.stringify({ version: 1, lead: { agent: "omp" }, roles: [{ name: "Review", agent: "codex" }] }));
  expect((await uiTestView(root, settings, scan, catalog, null)).usageIncomplete).toBeUndefined();
  await checkTesterChange(root, proposal([browser, command]));
  await expect(checkTesterChange(root, proposal([driver, command]))).rejects.toThrow("A team uses this UI tester");
});

it("distinguishes an unreadable team directory from an absent one", async () => {
  const dir = join(root, ".conductor", "teams");
  await rm(dir, { recursive: true });
  expect((await uiTestView(root, settings, scan, catalog, null)).usageIncomplete).toBeUndefined();
  await writeFile(dir, "not a directory");
  const view = await uiTestView(root, settings, scan, catalog, null);
  expect(view.usageIncomplete).toBe(true);
  expect(view.testers.find(t => t.id === "browser")?.offered).toBe(true);
  await expect(checkTesterChange(root, { projectId: "p", revision: "rev", patches: [{ path: ["uitest", "testers"], value: [] }] }))
    .rejects.toThrow("Could not check which teams");
});

it.each(["auto", "none"])("protects picked testers from removal, hiding and kind substitution during review in %s mode", async mode => {
  const proposal = (value: UiTestSettings["testers"]) => ({ projectId: "p", revision: "rev", patches: [{ path: ["uitest", "testers"], value }] });
  await checkTesterChange(root, proposal([]));
  await pickTesters(mode);
  const view = await uiTestView(root, settings, scan, catalog, null);
  expect(view.testers.find(t => t.id === "browser")?.usedBy).toEqual(["Web › QA"]);
  for (const value of [[], [{ id: "browser", kind: "mcp", on: true }], [{ id: "browser", kind: "skill", on: false }],
    [...settings.testers, { id: "orca-browser", kind: "orca", on: false }]] satisfies UiTestSettings["testers"][]) {
    await expect(checkTesterChange(root, proposal(value))).rejects.toThrow("A team uses this UI tester");
  }
});
