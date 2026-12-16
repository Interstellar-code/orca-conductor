import { spawnSync } from "node:child_process";

const commands = [
  { args: ["--version"] },
  { args: ["skills", "installed", "--json"], rows: "skills", tags: "providers",
    fields: ["id", "name", "description", "providers", "sourceKind", "sourceLabel", "agent", "agents"] },
  { args: ["mcp", "list", "--json"], rows: "servers", tags: "agentsOff",
    fields: ["id", "name", "transport", "agentsOff", "enabledForNewWorkspaces", "enabledWorkspaceCount", "disabledWorkspaceCount", "pluginKey", "agent", "agents"] },
];
const label = ({ args }) => `orca ${args.join(" ")}`;
const agents = ["claude", "codex", "gemini", "opencode", "omp"];
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function keys(value, allowed) {
  const known = allowed.filter((key) => Object.hasOwn(value, key));
  return { keys: known, otherKeyCount: Object.keys(value).length - known.length };
}

function summarize(stdout, command) {
  if (!command.rows) {
    const version = stdout.trim().match(/^(?:orca )?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/i)?.[1];
    if (!version) throw new Error("unrecognized version output");
    return { version };
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("non-JSON output");
  }
  if (parsed?.ok === false) throw new Error("Orca reported an error");
  const result = parsed?.ok === true ? parsed.result : parsed;
  const rows = result?.[command.rows];
  if (!object(result) || !Array.isArray(rows) || !rows.every(object)) throw new Error(`expected a ${command.rows} array of objects`);
  const labels = command.tags === "providers" ? [...agents, "agent-skills"] : agents;
  const counts = Object.fromEntries([...labels, "other"].map((tag) => [tag, 0]));
  let rowsWithTagArray = 0;
  for (const row of rows) {
    if (!Array.isArray(row[command.tags])) continue;
    rowsWithTagArray++;
    for (const tag of new Set(row[command.tags])) counts[labels.includes(tag) ? tag : "other"]++;
  }
  return {
    ...(parsed?.ok === true ? { envelope: keys(parsed, ["ok", "result", "meta", "requestId"]) } : {}),
    result: keys(result, [command.rows]),
    count: rows.length,
    firstRow: rows.length ? keys(rows[0], command.fields) : null,
    [command.tags]: { rowsWithArray: rowsWithTagArray, counts },
  };
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--dry-run") {
  for (const command of commands) console.log(label(command));
} else if (args.length !== 1 || args[0] !== "--yes") {
  console.error("Use --dry-run to list the calls or --yes to read this Mac's Orca lists.");
  process.exitCode = 1;
} else {
  const env = { ...process.env };
  // The spike is Mac-local even when a paired environment is selected in the shell.
  delete env.ORCA_ENVIRONMENT;
  delete env.ORCA_PAIRING_CODE;
  const file = env.ORCA_CLI_COMMAND || "orca";
  for (const command of commands) {
    const { error, stdout, status, signal } = spawnSync(file, command.args, {
      env, encoding: "utf8", timeout: 15_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    });
    if (error || status !== 0) {
      const safeCodes = ["ENOENT", "EACCES", "ETIMEDOUT", "ENOBUFS"];
      const reason = safeCodes.includes(error?.code) ? error.code : status !== null ? `exit ${status}` : signal ?? "process failed";
      console.error(`${label(command)}: ${reason} (raw output withheld)`);
      process.exitCode = 1;
      continue;
    }
    try {
      console.log(`${label(command)}: ${JSON.stringify(summarize(stdout, command))}`);
    } catch (error) {
      console.error(`${label(command)}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
