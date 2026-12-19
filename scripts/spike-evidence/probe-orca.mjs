#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const orca = process.env.ORCA_CLI_COMMAND || "orca";
const env = { ...process.env };
delete env.ORCA_ENVIRONMENT;
delete env.ORCA_PAIRING_CODE;

const fixed = [["--version"], ["--help"], ["exec", "--help"], ["screenshot", "--help"],
  ["file", "open", "--help"], ["ports", "--help"], ["computer", "--help"]];
let failed = false;

function run(file, args, label = `${file} ${args.join(" ")}`) {
  console.log(`\n$ ${label}`);
  const { stdout, stderr, status, signal, error } = spawnSync(file, args, {
    env, encoding: "utf8", timeout: 15_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  if (stdout) console.log(stdout.trimEnd());
  if (stderr) console.error(stderr.trimEnd());
  if (status !== 0 || error) {
    console.error(`FAILED: ${label} (${error?.code ?? signal ?? `exit ${status}`})`);
    failed = true;
    return null;
  }
  return stdout;
}

// Parse Orca's two-column help rows, not examples, argument spellings or descriptions.
function commands(help) {
  const body = (help ?? "").split(/^Common Commands:|^Run `orca /m)[0];
  return [...body.matchAll(/^ {2}([a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*)*)(?: {2,}\S| [A-Z]).*$/gm)]
    .map((match) => match[1].split(" "));
}

function browserBinary() {
  const candidates = orca.includes("/") ? [orca] : (env.PATH ?? "").split(delimiter).map((dir) => join(dir, orca));
  for (const candidate of candidates) {
    let path;
    try { path = realpathSync(candidate); } catch { continue; }
    const bundle = /^(.*\/Orca[^/]*\.app)\/Contents\//.exec(path)?.[1];
    if (bundle) return join(bundle, "Contents/Resources", `agent-browser-darwin-${process.arch}`);
  }
  return `/Applications/Orca.app/Contents/Resources/agent-browser-darwin-${process.arch}`;
}

function hostMethods(dir) {
  const file = join(dir, ".orca/types/orca-host/index.d.ts");
  const text = readFileSync(file, "utf8");
  const host = /^  export type HostMethods = \{\r?\n([\s\S]*?)^  }/m.exec(text)?.[1] ?? "";
  const names = [...host.matchAll(/^    "([^"\n]+)":/gm)].map((match) => match[1]);
  if (!names.length) throw new Error("HostMethods was not found in the generated typings");
  console.log("\nHost methods from .orca/types/orca-host/index.d.ts:");
  for (const name of names) console.log(name);
  const builtIns = /^    "commands\.run": \{\r?\n(.*)/m.exec(host)?.[1];
  if (builtIns) console.log(`commands.run ${builtIns.trim()}`);
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--dry-run") {
  for (const command of fixed) console.log(`${orca} ${command.join(" ")}`);
  console.log(`${orca} computer <each subcommand listed in help> --help`);
  console.log(`${orca} <each listed command containing quick or record> --help`);
  console.log(`Orca.app/Contents/Resources/agent-browser-darwin-${process.arch} --help`);
  console.log(`${orca} plugin types <temporary folder>; print host methods and remove temporary folder`);
} else if (args.length === 1 && args[0] === "--yes") {
  const seen = new Set(fixed.map((command) => command.join(" ")));
  function extra(command) {
    const label = [...command, "--help"].join(" ");
    if (seen.has(label)) return;
    seen.add(label);
    run(orca, [...command, "--help"]);
  }
  const outputs = fixed.map((command) => run(orca, command));
  const computer = commands(outputs.at(-1));
  if (outputs.at(-1) && !computer.length) {
    console.error("FAILED: no computer subcommands recognized in orca computer --help");
    failed = true;
  }
  for (const command of computer) extra(["computer", ...command]);
  for (const command of commands(outputs[1])) if (command.some((part) => /quick|record/i.test(part))) extra(command);
  run(browserBinary(), ["--help"], `Orca.app agent-browser --help`);

  const dir = mkdtempSync(join(tmpdir(), "conductor-spike-types-"));
  try {
    if (run(orca, ["plugin", "types", dir], `${orca} plugin types <temporary folder>`) !== null) hostMethods(dir);
  } catch (error) {
    console.error(`FAILED: generated host typings (${error.code ?? error.message})`);
    failed = true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
} else {
  console.error("Use --dry-run to list the calls or --yes to read this Mac’s Orca help and typings.");
  process.exitCode = 1;
}
