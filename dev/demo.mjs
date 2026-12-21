// Shows the real sidebar and Factory Board in a fake Orca, to click through a change before it merges.
//   npm run demo                      the code in this checkout
//   npm run demo -- --compare main    adds an Old/New switch against a Git ref
//   --skip-build uses the pages npm run test:ui just built. --port <n> (default 47831, 0 picks a free one). Page options: ?scenario=, ?sidebar=, ?theme=dark|light
// Open Board, factory and Settings reviews and limit approvals run real handlers against stand-in workspaces.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const { values } = parseArgs({ options: { compare: { type: "string" }, "skip-build": { type: "boolean" }, port: { type: "string", default: "47831" } } });
const repo = fileURLToPath(new URL("..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "conductor-demo-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0));

/** Builds one version's pages and its openBoard handler. */
async function prepare(root, name) {
  const run = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  const out = join(temp, name);
  mkdirSync(join(out, "project"), { recursive: true });
  if (name === "old" || !values["skip-build"]) {
    run("build.mjs");
    run("dev/build-teams-harness.mjs");
  }
  run("dev/build-board-harness.mjs", join(out, "board.html"), "production");
  await build({ entryPoints: [join(root, "src/worker/board-api.ts")], outfile: join(out, "board-api.mjs"), bundle: true, platform: "node", format: "esm", logLevel: "warning" });
  const { createBoardApi } = await import(pathToFileURL(join(out, "board-api.mjs")).href);
  await build({ entryPoints: [join(repo, "dev/settings-review-host.ts")], outfile: join(out, "settings-review-host.mjs"), bundle: true, platform: "node", format: "esm", logLevel: "warning" });
  const { settingsReviewHost, seedLimitsSettings, seedNotificationSettings } = await import(pathToFileURL(join(out, "settings-review-host.mjs")).href);
  const events = [];
  const project = join(out, "project");
  const reviewHosts = new Map();
  function reviewFor(scenario) {
    const notifications = name === "new" && typeof scenario === "string"
      && (scenario.startsWith("notifications") || scenario.startsWith("digest-row-") || scenario === "digest-time-invalid");
    const key = notifications || name === "new" && scenario?.startsWith("archive-evidence") ? scenario : "";
    if (!reviewHosts.has(key)) {
      const root = key ? join(out, "settings", key.replace(/[^a-z-]/g, "")) : project;
      mkdirSync(root, { recursive: true });
      const host = settingsReviewHost(root, (event, value, panel) => events.push({ key, event, value, panel }));
      reviewHosts.set(key, { key, host, root });
    }
    return reviewHosts.get(key);
  }
  let approvalHost;
  let factoryHost;
  let media;
  const mediaFixtures = new Map();
  const approvalFixtures = new Map();
  const factoryFixtures = new Map();
  if (name === "new") {
    const mediaBundle = join(out, "evidence-host.mjs");
    await build({ entryPoints: [join(repo, "dev/evidence-host.ts")], outfile: mediaBundle, bundle: true, platform: "node", format: "esm", logLevel: "warning" });
    media = await import(pathToFileURL(mediaBundle).href);
    const bundle = join(out, "limits-approval-host.mjs");
    await build({ entryPoints: [join(repo, "dev/limits-approval-host.ts")], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "warning" });
    approvalHost = (await import(pathToFileURL(bundle).href)).limitsApprovalHost;
    const factoryBundle = join(out, "factory-review-host.mjs");
    await build({ entryPoints: [join(repo, "dev/factory-review-host.ts")], outfile: factoryBundle, bundle: true, platform: "node", format: "esm", logLevel: "warning" });
    factoryHost = (await import(pathToFileURL(factoryBundle).href)).factoryReviewHost;
  }
  const page = (path) => readFileSync(path, "utf8");
  return {
    createBoardApi, events, project,
    reviewEvents(scenario, index) {
      const { key } = reviewFor(scenario);
      return events.slice(index).filter((event) => event.key === key);
    },
    async evidenceRequest(scenario, method, input) {
      if (!media || !/^(?:ui-check|evidence)(?:-[a-z]+)*$/.test(scenario)) throw new Error("Unknown evidence fixture.");
      if (!mediaFixtures.has(scenario)) mediaFixtures.set(scenario, media.evidenceHost(join(out, "media", scenario), scenario));
      return (await mediaFixtures.get(scenario)).request(method, input);
    },
    async settingsRequest(scenario, method, input, surface) {
      const review = reviewFor(scenario);
      if (method === "api.factorySettings") {
        if (review.key.startsWith("archive-evidence")) await (review.seeded ??= media.seedEvidenceSettings(review.root, scenario));
        else if (review.key) await (review.seeded ??= seedNotificationSettings(review.root, scenario));
        else if (name === "new" && scenario?.startsWith("agents")) await (review.seeded ??= seedLimitsSettings(project, scenario));
        return review.host.settings();
      }
      if (method === "api.openConductorPanel") return null;
      return review.host.request(method, input, surface);
    },
    async factoryReview(scenario, method, { input, allProjects, focused }, surface) {
      if (!factoryHost) throw new Error("Factory review fixture unavailable.");
      const { key } = reviewFor(scenario);
      const factoryScenario = ["paused", "all-paused", "all-projects", "paused-wins"].includes(scenario) ? scenario : "running";
      if (!factoryFixtures.has(factoryScenario)) {
        factoryFixtures.set(factoryScenario, factoryHost(join(out, "factory", factoryScenario), factoryScenario,
          (event, value, target) => events.push({ key, event, value, panel: target?.panel })));
      }
      const fixture = await factoryFixtures.get(factoryScenario);
      if (method !== "api.bulkFactoryReview") fixture.scope(allProjects, focused);
      return fixture.request(method, input, surface);
    },
    async limitApproval(scenario, method, input) {
      if (!approvalHost || !["out-of-credits", "held-for-you", "escalation-stalled"].includes(scenario)) throw new Error("Unknown limits approval fixture.");
      if (!approvalFixtures.has(scenario)) approvalFixtures.set(scenario, approvalHost(join(out, scenario), scenario));
      return (await approvalFixtures.get(scenario)).request(method, input);
    },
    files: {
      panel: page(join(root, "dev/panel-harness.html")),
      board: page(join(out, "board.html")),
      ...Object.fromEntries(["fixtures.js", "fake-orca.js", "teams.js"].map((file) => [file, page(join(root, "dev", file))])),
    },
  };
}

const versions = { new: await prepare(repo, "new") };
if (values.compare) {
  const commit = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${values.compare}^{commit}`], { cwd: repo, encoding: "utf8" }).trim();
  const root = join(temp, "source");
  mkdirSync(root);
  execFileSync("tar", ["-x", "-C", root], { input: execFileSync("git", ["archive", commit], { cwd: repo, maxBuffer: 1 << 30 }) });
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
  versions.old = await prepare(root, "old");
}

async function openBoard({ createBoardApi, project }, input, shown) {
  const tabs = [];
  const adapter = {
    orca: { host: { call: async (method, params) => {
      if (method === "project.list") return { projects: [{ id: "web", name: "web", path: project, hostId: "local" }] };
      if (method === "workspace.open") { shown = params.workspaceId; return { opened: true }; }
      throw new Error(`The demo has no answer for ${method}.`);
    } } },
    focusedWorkspace: async () => ({ workspaceId: shown }),
    listWorkspaces: async () => [
      { id: "main", projectId: "web", path: project, hostId: "local" },
      { id: "feature", projectId: "web", path: join(project, "feature"), hostId: "local" },
    ],
    openFile: async (workspaceId, path) => { tabs.push({ workspaceId, path }); },
  };
  const result = await createBoardApi({ adapter, changed: () => undefined }).openBoard(input);
  return { result, shown, tabs };
}

const escape = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const host = readFileSync(join(repo, "dev/demo.html"), "utf8")
  .replace("<html ", () => `<html data-compare="${escape(values.compare ?? "")}" `);
// The sample data is dated; start the pages' clock there so "ago" texts stay sensible.
const clock = `<script>{const R=Date,d=R.parse("2026-12-08T17:00:00Z")-R.now();window.Date=class extends R{constructor(...a){a.length?super(...a):super(R.now()+d)}static now(){return R.now()+d}}}</script>`;

const server = createServer(async (request, response) => {
  const send = (status, type, body) => response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body);
  try {
    const url = new URL(request.url, "http://demo");
    if (url.pathname === "/") return send(200, "text/html", host.replace("/* EVENT_CURSORS */", JSON.stringify(Object.fromEntries(Object.entries(versions).map(([name, version]) => [name, version.events.length])))));
    const [, name, file] = url.pathname.split("/");
    const version = Object.hasOwn(versions, name) ? versions[name] : undefined;
    if (version && file === "settings-events") {
      const index = Number(url.searchParams.get("after"));
      return send(200, "application/json", JSON.stringify({ events: version.reviewEvents(url.searchParams.get("scenario"), index), index: version.events.length }));
    }
    if (version && file === "settings-request" && request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { method, input, surface, scenario } = JSON.parse(body);
      try {
        const result = surface === "limits" ? await version.limitApproval(scenario, method, input)
          : surface === "evidence" ? await version.evidenceRequest(scenario, method, input)
          : method.endsWith("BulkFactory") || method === "api.bulkFactoryReview"
            ? await version.factoryReview(scenario, method, input, surface)
            : await version.settingsRequest(scenario, method, input, surface);
        return send(200, "application/json", JSON.stringify({ result }));
      } catch (error) { return send(200, "application/json", JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); }
    }
    if (version && file === "open-board" && request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      return send(200, "application/json", JSON.stringify(await openBoard(version, JSON.parse(body), url.searchParams.get("shown"))));
    }
    if (!version || !Object.hasOwn(version.files, file)) return send(404, "text/plain", "Not found");
    const text = version.files[file];
    // Translate the sidebar's fixture ID only at the bridge. Create errors in the requesting frame.
    const bridge = `<script>{
      const request=async(name,input,surface,scenario)=>{
        const {result,error}=await parent.settingsRequest(name,input,surface,scenario);
        if(error) throw new Error(error);
        return result;
      };
      window.__settingsWorker=(name,input)=>{
        const surface=${JSON.stringify(file === "board" ? "board" : "sidebar")};
        if(surface==="sidebar" && input.projectId==="project") input={...input,projectId:"web"};
        if(name==="api.openConductorPanel") parent.document.getElementById("sidebar").contentWindow.focus();
        return request(name,input,surface,new URLSearchParams(location.search).get("scenario"));
      };
      if(${JSON.stringify(name === "new")} && /^(ui-check|evidence)/.test(new URLSearchParams(parent.location.search).get("scenario")))
        window.__evidenceWorker=(name,input)=>request(name,input,"evidence");
      if(${JSON.stringify(name === "new" && file === "panel")}) window.__limitsWorker=(name,input,scenario)=>request(name,input,"limits",scenario);
      if(${JSON.stringify(name === "new" && file === "board")}) window.__requestBulkFactory=(input,allProjects)=>
        request("api.proposeBulkFactory",{input,allProjects,focused:"web"},"board",new URLSearchParams(location.search).get("scenario"));
      if(${JSON.stringify(name === "new" && file === "panel")}) window.__factoryReviewWorker=(name,input,focused)=>
        request(name,{input,allProjects:localStorage.getItem("fake.panelScope")==="true",focused},"sidebar",null);
    }<\/script>`;
    return file.endsWith(".js") ? send(200, "text/javascript", text) : send(200, "text/html", text.replace("<head>", () => `<head>${clock}${bridge}`));
  } catch (error) {
    send(500, "text/plain", String(error));
  }
});
server.on("error", (error) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${values.port} is in use: stop the other demo or pass --port <n>.` : String(error));
  process.exit(1);
});
server.listen(Number(values.port), "127.0.0.1", () => console.log(`demo ready: http://127.0.0.1:${server.address().port}/`));
