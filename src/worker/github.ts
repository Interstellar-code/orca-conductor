import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

export type GithubErrorCode = "gh-missing" | "gh-unauthenticated" | "cwd-missing" | "no-repository" | "not-found" | "network" | "rate-limit" | "rejected" | "invalid-response" | "unknown";

export class GithubError extends Error {
  constructor(public readonly code: GithubErrorCode, message: string, public readonly uncertain = false) {
    super(message);
    this.name = "GithubError";
  }
}

export type GhRunner = (binary: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<string>;

export interface GithubIssue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  url: string;
  labels: string[];
  author: string | null;
  createdAt: string;
}

export interface GithubComment {
  id: number;
  body: string;
  author: string | null;
  createdAt: string;
}

export interface GithubClientOptions {
  repository: string;
  cwd: string;
  runner?: GhRunner;
  binary?: string;
  env?: NodeJS.ProcessEnv;
}
export interface GithubClient {
  listIssues(query?: { state?: "open" | "closed" | "all"; label?: string }): Promise<GithubIssue[]>;
  browseIssues(query: { label: string; search?: string; limit?: number }): Promise<{ counts: { all: number; in: number; notIn: number }; issues: GithubIssue[] }>;
  getIssue(number: number): Promise<GithubIssue | null>;
  findIssuesByMarkers(markers: readonly string[]): Promise<Map<string, GithubIssue[]>>;
  listComments(number: number): Promise<GithubComment[]>;
  addLabel(number: number, label: string): Promise<void>;
  createLabel(name: string): Promise<void>;
  ensureLabel(name: string): Promise<void>;
  createIssue(title: string, body: string, label: string): Promise<GithubIssue>;
  addComment(number: number, body: string): Promise<void>;
  closeDuplicate(number: number): Promise<void>;
}


/** A stalled `gh` must not hold the single-flight sweep guard forever; a timeout is classified as an uncertain interruption. */
const GH_TIMEOUT_MS = 60_000;

const execRunner: GhRunner = async (binary, args, options) => {
  try {
    const { stdout } = await promisify(execFile)(binary, args, { timeout: GH_TIMEOUT_MS, ...options, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    // execFile reports ENOENT for either a missing binary or a missing cwd.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const cwd = await stat(options.cwd).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code !== "ENOENT" && failure.code !== "ENOTDIR") throw failure;
      });
      if (!cwd?.isDirectory()) throw new GithubError("cwd-missing", "The project working directory is missing.");
    }
    throw error;
  }
};
function findBinary(env: NodeJS.ProcessEnv): string {
  if (env.ORCA_CONDUCTOR_GH) return env.ORCA_CONDUCTOR_GH;
  const paths = [...(env.PATH ?? "").split(delimiter).filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const path of paths) {
    const candidate = join(path, process.platform === "win32" ? "gh.exe" : "gh");
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* Try the next directory. */ }
  }
  return "gh";
}

function classify(error: unknown, uncertain: boolean): GithubError {
  if (error instanceof GithubError) return error;
  const e = error as { code?: string | number | null; message?: string; stderr?: string; cmd?: string; killed?: boolean; signal?: string | null };
  const processFailure = e != null && typeof e === "object" && ("stderr" in e || "cmd" in e || "killed" in e || "signal" in e);
  const interrupted = e?.killed === true || !!e?.signal || e?.code === "ETIMEDOUT" || e?.code === "ABORT_ERR" || e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
  if (interrupted) return new GithubError(e?.code === "ETIMEDOUT" ? "network" : "unknown", "GitHub command interrupted", uncertain);
  const message = (processFailure ? e?.stderr?.trim() : e?.message) || "GitHub command failed";
  const text = message.toLowerCase();
  let code: GithubErrorCode = "unknown";
  if (e?.code === "ENOENT") code = "gh-missing";
  else if (/rate limit|http 429/.test(text)) code = "rate-limit";
  else if (/not logged|not authenticated|authentication|http 401|gh auth login/.test(text)) code = "gh-unauthenticated";
  else if (/no repository|not a git repository|could not resolve to a repository/.test(text)) code = "no-repository";
  else if (/http 404|not found/.test(text)) code = "not-found";
  else if (/http 4\d\d|validation failed|forbidden/.test(text)) code = "rejected";
  else if (/network|connection|timed? out|econn|enotfound|could not resolve host|tls/.test(text)) code = "network";
  const definitive = code === "gh-missing" || code === "gh-unauthenticated" || code === "no-repository" || /http 4\d\d/.test(text);
  return new GithubError(code, code === "gh-missing" ? `gh-missing: ${message}` : message, uncertain && !definitive);
}

type RawIssue = { number: number; title: string; body: string | null; state: "open" | "closed"; html_url: string; labels: Array<{ name: string } | string>; user: { login: string } | null; created_at: string; pull_request?: unknown };
type Connection<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type GraphIssue = {
  id: string; number: number; title: string; body: string; state: "OPEN" | "CLOSED"; url: string;
  author: { login: string } | null; createdAt: string; labels: Connection<{ name: string }>;
};
type GraphComment = Omit<GithubComment, "id" | "author"> & { id: string | null; author: { login: string } | null };
const pageInfo = "pageInfo { hasNextPage endCursor }";
const labelPage = `nodes { name } ${pageInfo}`;

function issue(raw: RawIssue): GithubIssue {
  if (!raw || !Number.isInteger(raw.number) || raw.number <= 0 || typeof raw.title !== "string" || !["open", "closed"].includes(raw.state) || typeof raw.html_url !== "string" || typeof raw.created_at !== "string" || (raw.body !== null && typeof raw.body !== "string") || !Array.isArray(raw.labels) || !raw.labels.every((label) => typeof label === "string" || (label !== null && typeof label === "object" && typeof label.name === "string"))) {
    throw new GithubError("invalid-response", "Invalid GitHub issue response");
  }
  return { number: raw.number, title: raw.title, body: raw.body ?? "", state: raw.state, url: raw.html_url, labels: raw.labels.map((label) => typeof label === "string" ? label : label.name), author: raw.user?.login ?? null, createdAt: raw.created_at };
}

export function createGithubClient(options: GithubClientOptions): GithubClient {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.repository)) throw new GithubError("no-repository", "Expected an owner/repository identifier");
  const env = options.env ?? process.env;
  const binary = options.binary ?? findBinary(env);
  const runner = options.runner ?? execRunner;
  const base = `repos/${options.repository}`;
  const [owner, repo] = options.repository.split("/");
  const repositoryFields = ["-f", `owner=${owner}`, "-f", `repo=${repo}`];
  const repositoryVariables = "$owner: String!, $repo: String!, $cursor: String";
  const repository = "repository(owner: $owner, name: $repo)";

  async function json<T>(args: string[], write: boolean): Promise<T> {
    let output: string;
    try {
      output = await runner(binary, ["api", ...args], { cwd: options.cwd, env });
    } catch (error) {
      throw classify(error, write);
    }
    try { return JSON.parse(output) as T; }
    catch { throw new GithubError("invalid-response", "Invalid JSON from GitHub", write); }
  }

  function request<T>(path: string, method: "GET" | "POST" | "PATCH", fields: string[] = []) {
    return json<T>([path, "--method", method, ...fields.flatMap((field) => ["-f", field])], method !== "GET");
  }

  async function graph<T>(query: string, fields: string[], cursor?: string): Promise<T> {
    const response = await json<{ data?: T; errors?: Array<{ message: string }> }>([
      "graphql", "-f", `query=${query}`, ...fields, ...(cursor === undefined ? [] : ["-f", `cursor=${cursor}`]),
    ], false);
    if (response?.errors?.length) throw classify(new Error(response.errors[0].message), false);
    if (!response?.data) throw new GithubError("invalid-response", "Missing GitHub query data");
    return response.data;
  }

  function repoResult<T>(data: { repository?: T | null }): T {
    if (data.repository === null) throw new GithubError("no-repository", "GitHub repository is unavailable.");
    if (!data.repository) throw new GithubError("invalid-response", "Missing GitHub repository data");
    return data.repository;
  }

  async function* pages<T>(load: (cursor?: string) => Promise<Connection<T> | undefined>, first?: Connection<T>): AsyncGenerator<T> {
    let cursor: string | undefined;
    const visited = new Set<string>();
    for (let page = first ?? await load(); ; page = await load(cursor)) {
      if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") {
        throw new GithubError("invalid-response", "Invalid GitHub connection page");
      }
      yield* page.nodes;
      if (!page.pageInfo.hasNextPage) return;
      const next = page.pageInfo.endCursor;
      if (!next || typeof next !== "string" || visited.has(next)) throw new GithubError("invalid-response", "Invalid GitHub page cursor");
      visited.add(next);
      cursor = next;
    }
  }

  async function* issues(query: { state?: "open" | "closed" | "all"; label?: string }): AsyncGenerator<GithubIssue> {
    const state = query.state ?? "open";
    const states = state === "all" ? "[OPEN, CLOSED]" : state.toUpperCase();
    const filtered = query.label !== undefined;
    const document = `query(${repositoryVariables}${filtered ? ", $label: String!" : ""}) {
      ${repository} {
        issues(first: 100, after: $cursor, states: ${states}, orderBy: {field: CREATED_AT, direction: DESC}${filtered ? ", labels: [$label]" : ""}) {
          nodes { id number title body state url createdAt author { login } labels(first: 100) { ${labelPage} } }
          ${pageInfo}
        }
      }
    }`;
    const fields = filtered ? [...repositoryFields, "-f", `label=${query.label}`] : repositoryFields;
    const rows = pages(async (cursor) => repoResult(await graph<{ repository: { issues: Connection<GraphIssue> } }>(document, fields, cursor)).issues);
    for await (const row of rows) {
      if (!row?.labels) throw new GithubError("invalid-response", "Missing GitHub issue labels");
      const labels = [];
      for await (const label of pages(async (cursor) => (await graph<{ node: { labels: Connection<{ name: string }> } | null }>(
        `query($id: ID!, $cursor: String) { node(id: $id) { ... on Issue { labels(first: 100, after: $cursor) { ${labelPage} } } } }`,
        ["-f", `id=${row.id}`], cursor,
      )).node?.labels, row.labels)) labels.push(label);
      yield issue({
        number: row.number, title: row.title, body: row.body, state: row.state?.toLowerCase() as RawIssue["state"],
        html_url: row.url, created_at: row.createdAt, labels, user: row.author,
      });
    }
  }

  async function listIssues(query: { state?: "open" | "closed" | "all"; label?: string } = {}): Promise<GithubIssue[]> {
    const rows: GithubIssue[] = [];
    for await (const row of issues(query)) rows.push(row);
    return rows;
  }

  async function findIssuesByMarkers(markers: readonly string[]): Promise<Map<string, GithubIssue[]>> {
    const matches = new Map<string, GithubIssue[]>(markers.map((marker) => [marker, []]));
    if (matches.size === 0) return matches;
    for await (const row of issues({ state: "all" })) {
      const seen = new Set<string>();
      for (const line of row.body.split(/\r?\n/)) {
        const bucket = matches.get(line);
        if (!bucket || seen.has(line)) continue;
        seen.add(line);
        bucket.push(row);
      }
    }
    return matches;
  }

  return {
    listIssues,
    async browseIssues(query: { label: string; search?: string; limit?: number }) {
      const all = await listIssues({ state: "open" });
      const inFactory = all.filter((row) => row.labels.includes(query.label)).length;
      const search = query.search?.toLowerCase() ?? "";
      const matches = all.filter((row) => row.title.toLowerCase().includes(search));
      return { counts: { all: all.length, in: inFactory, notIn: all.length - inFactory }, issues: query.limit === undefined ? matches : matches.slice(0, Math.max(0, query.limit)) };
    },
    async getIssue(number: number): Promise<GithubIssue | null> {
      try {
        const row = await request<RawIssue>(`${base}/issues/${number}`, "GET");
        return row.pull_request ? null : issue(row);
      } catch (error) {
        if (!(error instanceof GithubError) || error.code !== "not-found" || !/http 404/i.test(error.message)) throw error;
        try {
          const info = await request<{ full_name?: string }>(base, "GET");
          if (typeof info?.full_name !== "string") throw new GithubError("invalid-response", "Invalid GitHub repository response");
        } catch (lookupError) {
          if (lookupError instanceof GithubError && lookupError.code === "not-found") {
            throw new GithubError("no-repository", "GitHub repository is unavailable.");
          }
          throw lookupError;
        }
        return null;
      }
    },
    findIssuesByMarkers,
    async listComments(number: number): Promise<GithubComment[]> {
      const document = `query(${repositoryVariables}, $number: Int!) {
        ${repository} {
          issue(number: $number) {
            comments(first: 100, after: $cursor) {
              nodes { id: fullDatabaseId body author { login } createdAt }
              ${pageInfo}
            }
          }
        }
      }`;
      const fields = [...repositoryFields, "-F", `number=${number}`];
      const rows = pages(async (cursor) => {
        const result = repoResult(await graph<{ repository: { issue: { comments: Connection<GraphComment> } | null } }>(document, fields, cursor));
        if (result.issue === null) throw new GithubError("not-found", `GitHub issue #${number} was not found.`);
        return result.issue?.comments;
      });
      const comments: GithubComment[] = [];
      for await (const row of rows) {
        const id = typeof row?.id === "string" && /^\d+$/.test(row.id) ? Number(row.id) : NaN;
        if (!Number.isSafeInteger(id) || id <= 0 || typeof row.body !== "string" || typeof row.createdAt !== "string") {
          throw new GithubError("invalid-response", "Invalid GitHub comment response");
        }
        comments.push({ id, body: row.body, author: row.author?.login ?? null, createdAt: row.createdAt });
      }
      return comments;
    },
    async addComment(number: number, body: string): Promise<void> {
      const comment = await request<{ id: number; body: string }>(`${base}/issues/${number}/comments`, "POST", [`body=${body}`]);
      if (!comment?.id || comment.body !== body) throw new GithubError("invalid-response", "GitHub did not confirm the duplicate comment.", true);
    },
    async closeDuplicate(number: number): Promise<void> {
      const closed = await request<RawIssue>(`${base}/issues/${number}`, "PATCH", ["state=closed"]);
      if (closed?.number !== number || closed.state !== "closed" || closed.pull_request) {
        throw new GithubError("invalid-response", "GitHub did not confirm the issue was closed.", true);
      }
    },
    async addLabel(number: number, label: string): Promise<void> {
      await request<unknown>(`${base}/issues/${number}/labels`, "POST", [`labels[]=${label}`]);
    },
    async createLabel(name: string): Promise<void> {
      await request<unknown>(`${base}/labels`, "POST", [`name=${name}`, "color=ededed"]);
    },
    async ensureLabel(name: string): Promise<void> {
      const path = `${base}/labels/${encodeURIComponent(name)}`;
      try {
        await request<unknown>(path, "GET");
        return;
      } catch (error) {
        if (!(error instanceof GithubError) || error.code !== "not-found") throw error;
      }
      try {
        await request<unknown>(`${base}/labels`, "POST", [`name=${name}`, "color=ededed"]);
      } catch (error) {
        if (!(error instanceof GithubError) || error.code !== "rejected" || !/http 422/i.test(error.message)) throw error;
        try {
          await request<unknown>(path, "GET");
        } catch (lookupError) {
          if (lookupError instanceof GithubError && lookupError.code === "not-found") throw error;
          throw lookupError;
        }
      }
    },
    async createIssue(title: string, body: string, label: string): Promise<GithubIssue> {
      const row = await request<RawIssue>(`${base}/issues`, "POST", [`title=${title}`, `body=${body}`, `labels[]=${label}`]);
      try { return issue(row); }
      catch { throw new GithubError("invalid-response", "Invalid GitHub issue response", true); }
    },
  };
}

