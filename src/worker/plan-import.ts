import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { PendingBrief, PlanProvenance } from "../shared/collab";
import { MAX_PLAN_BYTES, parsePlan, projectPlan, validatePlan } from "../shared/plan-template";
import { matchPreset, type Preset, type Team } from "../shared/team";
import type { TeamSource } from "./store";
import { AmbiguousPresetError, findTeamFile, teamFiles, type TeamFile } from "./teams";

interface ImportIssue {
  path: string;
  line: number | null;
  code: string;
  message: string;
}

export interface ResolvedPlanTeam {
  team: Team;
  source: Exclude<TeamSource, { kind: "inline" }>;
}

interface PlanInput {
  root: string;
  path: string;
  phase?: number;
  entry?: string;
  resolveTeam(name: string): Promise<ResolvedPlanTeam | null>;
  source: PlanProvenance["source"];
}

type ImportedBrief = Omit<PendingBrief, "seq" | "epoch" | "at" | "plan"> & { plan: PlanProvenance };
type ImportResult = { ok: true; team: ResolvedPlanTeam; pending: ImportedBrief; warnings: string[] } | { ok: false; errors: ImportIssue[] };
type PlanBytes = { path: string; bytes: Buffer; digest: string };
const git = promisify(execFile);

export function formatPlanErrors(errors: readonly ImportIssue[]): string {
  return errors.map(({ path, line, code, message }) => `${path}${line === null ? "" : `:${line}`} [${code}]: ${message}`).join("\n");
}

export class InvalidPlanTeamFileError extends Error {}

/** As with --team: explicit checkout file, title or filename stem, then a preset. */
export async function resolvePlanTeam(root: string, name: string, presets: readonly Preset[] | (() => Promise<readonly Preset[]>)): Promise<ResolvedPlanTeam | null> {
  return resolvePlanTeamFromFiles(await teamFiles(root), name, presets);
}

export async function resolvePlanTeamFromFiles(files: readonly TeamFile[], name: string, presets: readonly Preset[] | (() => Promise<readonly Preset[]>)): Promise<ResolvedPlanTeam | null> {
  const file = findTeamFile(files, name);
  if (file) {
    if (!file.team) throw new InvalidPlanTeamFileError(`The team file ${file.file} has problems: ${file.errors.join("; ")}`);
    return { team: file.team, source: { kind: "file", file: file.file } };
  }
  const preset = matchPreset(typeof presets === "function" ? await presets() : presets, name, "prefix");
  if (typeof preset === "string") throw new AmbiguousPresetError(preset);
  return preset ? { team: preset.team, source: { kind: "preset", presetId: preset.id } } : null;
}

async function readWorkspaceFile(root: string, path: string, maxBytes?: number): Promise<{ path: string; bytes: Buffer }> {
  const raw = path.replace(/\\/g, "/");
  const parts = raw.split("/").filter((part) => part && part !== ".");
  if (!parts.length || /^(?:\/|[a-z]:)|\0/i.test(raw) || parts.includes("..")) throw new Error("Use a file path relative to the workspace root.");
  let target = root;
  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error("Symlinks are not allowed in the import path.");
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) throw new Error("The import path must name a regular file.");
  }
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const actual = await realpath(target);
    const inside = relative(root, actual);
    const current = await lstat(target);
    if (!info.isFile() || !current.isFile() || current.ino !== info.ino || current.dev !== info.dev || inside === ".." || inside.startsWith(`..${sep}`) || join(root, inside) !== actual) {
      throw new Error("The import path no longer names a regular file inside the workspace.");
    }
    if (maxBytes === undefined) return { path: parts.join("/"), bytes: await file.readFile() };
    if (info.size > maxBytes) throw new Error(`Plan exceeds ${maxBytes} bytes.`);
    // Bound a growing file as well as a large file already on disk.
    let bytes = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
      if (length > maxBytes) throw new Error(`Plan exceeds ${maxBytes} bytes.`);
      if (length === bytes.length) {
        const larger = Buffer.allocUnsafe(Math.min(maxBytes + 1, bytes.length * 2));
        bytes.copy(larger);
        bytes = larger;
      }
    }
    return { path: parts.join("/"), bytes: bytes.subarray(0, length) };
  } finally {
    await file.close();
  }
}

async function readPlan(root: string, path: string): Promise<PlanBytes> {
  if (!path.endsWith(".md")) throw new Error("A plan must be a .md file.");
  const file = await readWorkspaceFile(root, path, MAX_PLAN_BYTES);
  return { ...file, digest: `sha256:${createHash("sha256").update(file.bytes).digest("hex")}` };
}

/** Kickoff rechecks the same contained file and exact-byte digest, without reimporting the brief. */
export async function readPlanDigest(root: string, path: string): Promise<string> {
  return (await readPlan(await realpath(root), path)).digest;
}

const REVIEW_MISSING = 'Add a passing plan review verdict (reviewer "review") for these exact plan bytes.';
// Verdicts from the retired two-part review: a pass never counts, but a failure for these exact bytes still blocks.
const RETIRED_REVIEWERS: readonly unknown[] = ["egm", "readiness"];

async function reviewIssues(root: string, path: string, digest: string): Promise<ImportIssue[]> {
  const issue = (code: string, message: string, line: number | null = null) => ({ path, code, message, line });
  let bytes: Buffer;
  try {
    ({ bytes } = await readWorkspaceFile(root, path));
  } catch (error) {
    return [(error as NodeJS.ErrnoException).code === "ENOENT"
      ? issue("REVIEW_REQUIRED", REVIEW_MISSING)
      : issue("REVIEW_FORMAT", error instanceof Error ? error.message : String(error))];
  }
  let reviewed = false;
  const errors: ImportIssue[] = [];
  for (const [index, text] of bytes.toString("utf8").split(/\r?\n/).entries()) {
    if (!text.trim()) continue;
    const line = index + 1;
    let record: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
      record = value as Record<string, unknown>;
    } catch (error) {
      errors.push(issue("REVIEW_FORMAT", error instanceof Error ? error.message : String(error), line));
      continue;
    }
    if (record.type === "verdict") {
      const { reviewer, result, digest: evidenceDigest } = record;
      const retired = RETIRED_REVIEWERS.includes(reviewer);
      if (Object.keys(record).length !== 4 || (reviewer !== "review" && !retired) || (result !== "pass" && result !== "fail") || typeof evidenceDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(evidenceDigest)) {
        errors.push(issue("REVIEW_FORMAT", 'Expected a verdict with exactly type, reviewer "review", result and a lowercase SHA-256 digest.', line));
        continue;
      }
      if (evidenceDigest !== digest) continue;
      if (retired) {
        if (result === "fail") errors.push(issue("REVIEW_FAILED", "An earlier plan review failed for this plan digest.", line));
        continue;
      }
      if (reviewed) errors.push(issue("REVIEW_DUPLICATE", "Duplicate plan review verdict for this plan digest.", line));
      else {
        reviewed = true;
        if (result === "fail") errors.push(issue("REVIEW_FAILED", "The plan review failed.", line));
      }
    } else if (typeof record.severity === "string" && /^(blocker|major)$/i.test(record.severity)) {
      const closed = record.outcome === "fixed" || ((record.outcome === "rejected" || record.outcome === "deferred") && typeof record.reason === "string" && record.reason.trim());
      if (!closed) errors.push(issue("REVIEW_FINDING", `Resolve this ${record.severity} finding before import.`, line));
    }
  }
  if (!errors.length && !reviewed) errors.push(issue("REVIEW_REQUIRED", REVIEW_MISSING));
  return errors;
}

export async function importPlan(input: PlanInput): Promise<ImportResult> {
  const fail = (code: string, message: string): ImportResult => ({ ok: false, errors: [{ code, path: input.path, line: null, message }] });
  let root: string;
  let file: PlanBytes;
  let text: string;
  try {
    root = await realpath(input.root);
    file = await readPlan(root, input.path);
    text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  } catch (error) {
    return fail("PLAN_READ", error instanceof Error ? error.message : String(error));
  }
  const plan = parsePlan(text);
  const invalid = (errors: readonly Omit<ImportIssue, "path">[]): ImportResult => ({ ok: false, errors: errors.map((error) => ({ ...error, path: file.path })) });
  const selected = validatePlan(plan, { phase: input.phase });
  if (!selected.selection) return invalid(selected.errors);
  const projection = projectPlan(selected.selection);
  let team: ResolvedPlanTeam | null;
  try {
    team = await input.resolveTeam(projection.team);
  } catch (error) {
    return fail("TEAM_RESOLVE", error instanceof Error ? error.message : String(error));
  }
  if (!team) return fail("TEAM_RESOLVE", `No team or preset matches ${JSON.stringify(projection.team)} in this workspace.`);
  const checked = validatePlan(plan, { phase: input.phase, roles: team.team.roles.map((role) => role.name) });
  if (!checked.selection) return invalid(checked.errors);

  const entry = input.entry?.trim() || null;
  if ((projection.phase ?? 1) > 1 && !entry) return fail("ENTRY_REF", "A later phase requires an entry git ref already in this workspace's HEAD history.");
  if (entry) {
    try {
      const options = { cwd: root, timeout: 5000, windowsHide: true };
      const { stdout } = await git("git", ["rev-parse", "--verify", "--end-of-options", `${entry}^{commit}`], options);
      await git("git", ["merge-base", "--is-ancestor", stdout.trim(), "HEAD"], options);
    } catch {
      return fail("ENTRY_REF", `Entry ${JSON.stringify(entry)} must resolve to a commit in this workspace's HEAD history.`);
    }
  }
  const required = projection.review === "required";
  if (required) {
    const errors = await reviewIssues(root, file.path.replace(/\.md$/, ".review.jsonl"), file.digest);
    if (errors.length) return { ok: false, errors };
  }
  const { brief, roles, tasks, rounds, planApproval, labels, phase, phases, status } = projection;
  return {
    ok: true,
    team,
    pending: { brief, roles, tasks, rounds, planApproval, reason: "", plan: {
      template: "conductor-plan v1", path: file.path, digest: file.digest, phase, phases, source: input.source, labels, entry,
      review: required ? "required-passed" : "not-required",
    } },
    warnings: [status.startsWith("approved") ? "Status: approved is informational; it is not authorization. The owner must still confirm the brief." : ""].filter(Boolean),
  };
}
