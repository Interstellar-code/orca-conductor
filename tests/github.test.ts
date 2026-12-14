import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createGithubClient, GithubError, type GhRunner } from "../src/worker/github.js";

const issue = (number: number, labels: string[] = [], body = "") => ({ number, title: `Issue ${number}`, body, state: "open", html_url: `https://example/${number}`, created_at: "2026-01-01", user: { login: "user" }, labels: labels.map((name) => ({ name })) });
const graphIssue = (raw: ReturnType<typeof issue>) => ({
  id: `issue-${raw.number}`, number: raw.number, title: raw.title, body: raw.body, state: raw.state.toUpperCase(),
  url: raw.html_url, createdAt: raw.created_at, author: raw.user,
  labels: { nodes: raw.labels, pageInfo: { hasNextPage: false, endCursor: null } },
});

function fake(pages: Record<string, unknown> = {}) {
  const calls: string[][] = [];
  const runner: GhRunner = async (_binary, args) => {
    calls.push(args);
    if (args[1] !== "graphql") return JSON.stringify(pages[args[1]] ?? []);
    const number = args.find((arg) => arg.startsWith("number="))?.slice("number=".length);
    const path = `repos/owner/repo/issues${number ? `/${number}/comments` : ""}`;
    const after = args.includes("cursor=next");
    const rows = (pages[`${path} page=${after ? 2 : 1}`] ?? pages[path] ?? []) as Array<
      ReturnType<typeof issue> & { pull_request?: unknown; id?: number }
    >;
    const pageInfo = { hasNextPage: !after && `${path} page=2` in pages, endCursor: "next" };
    const repository = number
      ? { issue: { comments: { nodes: rows.map((row) => ({ id: row.id, body: row.body, author: row.user, createdAt: row.created_at })), pageInfo } } }
      : { issues: { nodes: rows.filter((row) => !row.pull_request).map(graphIssue), pageInfo } };
    return JSON.stringify({ data: { repository } });
  };
  return { calls, client: createGithubClient({ repository: "owner/repo", cwd: "/project", runner, binary: "gh" }) };
}

describe("GitHub client", () => {
  it("uses a stable cursor when removal from the first page shifts REST offsets", async () => {
    const first = Array.from({ length: 100 }, (_, i) => issue(i + 1));
    const runner: GhRunner = async (_binary, args) => {
      if (args[1] !== "graphql") {
        return JSON.stringify(args.includes("page=2") ? [] : first);
      }
      const after = args.includes("cursor=after-100");
      return JSON.stringify({ data: { repository: { issues: {
        nodes: (after ? [issue(101)] : first).map(graphIssue),
        pageInfo: { hasNextPage: !after, endCursor: after ? null : "after-100" },
      } } } });
    };
    const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner });
    expect((await client.listIssues()).map((row) => row.number)).toEqual([...first.map((row) => row.number), 101]);
  });

  it("batches exact markers in one repository traversal including closed duplicate matches", async () => {
    const a = "<!-- intake:a -->";
    const b = "<!-- intake:b -->";
    let traversals = 0;
    const runner: GhRunner = async (_binary, args) => {
      traversals++;
      if (!args.includes("owner=owner") || !args.includes("repo=repo")) throw new Error("Unscoped issue query");
      return JSON.stringify({ data: { repository: { issues: {
        nodes: [
          { ...graphIssue(issue(1, [], `body\r\n${a}\r\n${b}`)), state: "CLOSED" },
          graphIssue(issue(2, [], `${a}\n${a}`)),
          graphIssue(issue(3, [], `${b} trailing text`)),
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } });
    };
    const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner });
    const index = await client.findIssuesByMarkers([a, b, "<!-- intake:missing -->"]);
    expect(index.get(a)?.map((row) => row.number)).toEqual([1, 2]);
    expect(index.get(b)?.map((row) => [row.number, row.state])).toEqual([[1, "closed"]]);
    expect(index.get("<!-- intake:missing -->")).toEqual([]);
    expect(traversals).toBe(1);
  });

  it("distinguishes a missing executable from a missing checkout on a real spawn", async () => {
    const binary = join(tmpdir(), `missing-gh-${process.pid}`);
    const lookup = (cwd: string) => createGithubClient({ repository: "owner/repo", cwd, binary }).getIssue(1);
    await expect(lookup(tmpdir())).rejects.toMatchObject({ code: "gh-missing" });
    await expect(lookup(`${binary}-cwd`)).rejects.toMatchObject({ code: "cwd-missing" });
  });

  it("requires a reachable repository before returning null for an issue 404", async () => {
    for (const [repoError, code] of [[null, null], ["HTTP 404: Not Found", "no-repository"], ["HTTP 403: rate limit", "rate-limit"]] as const) {
      const paths: string[] = [];
      const runner: GhRunner = async (_binary, args) => {
        paths.push(args[1]);
        if (args[1].endsWith("/issues/123")) throw new Error("HTTP 404: Not Found");
        if (repoError) throw new Error(repoError);
        return JSON.stringify({ full_name: "owner/repo" });
      };
      const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner });
      if (code) await expect(client.getIssue(123)).rejects.toMatchObject({ code });
      else await expect(client.getIssue(123)).resolves.toBeNull();
      expect(paths).toEqual(["repos/owner/repo/issues/123", "repos/owner/repo"]);
    }
  });

  it("exhausts labelled pages and excludes pull requests", async () => {
    const first = Array.from({ length: 100 }, (_, i) => issue(i + 1, ["factory"]));
    const f = fake({ "repos/owner/repo/issues page=1": first, "repos/owner/repo/issues page=2": [issue(101, ["factory"]), { ...issue(102), pull_request: {} }] });
    const result = await f.client.listIssues({ state: "open", label: "factory" });
    expect(result.map((v) => v.number)).toContain(101);
    expect(result).toHaveLength(101);
    expect(f.calls[0]).toContain("label=factory");
    expect(f.calls[1]).toContain("cursor=next");
  });

  it("counts all open issues and searches before limiting", async () => {
    const first = Array.from({ length: 100 }, (_, i) => issue(i + 1, ["factory"]));
    const f = fake({ "repos/owner/repo/issues page=1": first, "repos/owner/repo/issues page=2": [{ ...issue(101), title: "Needle" }] });
    const result = await f.client.browseIssues({ label: "factory", search: "needle", limit: 1 });
    expect(result.counts).toEqual({ all: 101, in: 100, notIn: 1 });
    expect(result.issues.map((v) => v.number)).toEqual([101]);
  });

  it("looks up closed issues, returns body, and reconciles exact markers across all states", async () => {
    const first = Array.from({ length: 100 }, (_, i) => issue(i + 1));
    const closed = { ...issue(101, [], "details\n<!-- intake:abc -->"), state: "closed" };
    const f = fake({ "repos/owner/repo/issues/101": closed, "repos/owner/repo/issues page=1": first, "repos/owner/repo/issues page=2": [closed, issue(102, [], "<!-- intake:abc --> suffix")] });
    expect((await f.client.getIssue(101))?.body).toContain("details");
    expect((await f.client.findIssuesByMarkers(["<!-- intake:abc -->"])).get("<!-- intake:abc -->")?.map((v) => v.number)).toEqual([101]);
    expect(f.calls[1].some((arg) => arg.includes("states: [OPEN, CLOSED]"))).toBe(true);
  });

  it("pages comments and writes using argv fields", async () => {
    const f = fake({ "repos/owner/repo/issues/1/comments": [{ id: "3456789012", body: "hello", user: { login: "u" }, created_at: "now" }], "repos/owner/repo/issues": issue(2) });
    expect((await f.client.listComments(1))[0]).toMatchObject({ id: 3456789012, body: "hello" });
    expect(f.calls[0].some((arg) => arg.includes("id: fullDatabaseId"))).toBe(true);
    await f.client.addLabel(1, "factory");
    await f.client.createLabel("factory");
    await f.client.createIssue("title", "body", "factory");
    const create = f.calls.find((args) => args[1] === "repos/owner/repo/issues" && args.includes("POST"));
    expect(create).toContain("labels[]=factory");
    expect(create).toContain("body=body");
  });

  it("preserves distinct failures and uncertain writes", async () => {
    const runner: GhRunner = async () => { throw Object.assign(new Error("HTTP 403: API rate limit exceeded"), { code: 1 }); };
    const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner, binary: "gh" });
    await expect(client.listIssues()).rejects.toMatchObject({ code: "rate-limit", uncertain: false });
    await expect(client.addLabel(1, "factory")).rejects.toMatchObject({ code: "rate-limit", uncertain: false });
    expect(new GithubError("network", "offline", true)).toBeInstanceOf(Error);
  });

  it("uses the configured binary and preserves ambiguous failures instead of inferring attribution", async () => {
    const calls: string[] = [];
    const runner: GhRunner = async (binary) => {
      calls.push(binary);
      throw Object.assign(new Error("connection timed out"), { code: "ETIMEDOUT" });
    };
    const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner, env: { ORCA_CONDUCTOR_GH: "/custom/gh" } });
    await expect(client.addLabel(1, "factory")).rejects.toMatchObject({ code: "network", uncertain: true });
    await expect(client.getIssue(1)).rejects.toMatchObject({ code: "network", uncertain: false });
    expect(calls).toEqual(["/custom/gh", "/custom/gh"]);
  });

  it("exhausts comment pages and reports missing tools and invalid responses", async () => {
    const comment = { id: "1", body: "hello", user: null, created_at: "now" };
    const f = fake({ "repos/owner/repo/issues/1/comments page=1": Array(100).fill(comment), "repos/owner/repo/issues/1/comments page=2": [comment] });
    expect(await f.client.listComments(1)).toHaveLength(101);
    const missing = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); } });
    await expect(missing.listIssues()).rejects.toMatchObject({ code: "gh-missing" });
    const invalid = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => "not json" });
    await expect(invalid.createIssue("title", "body", "factory")).rejects.toMatchObject({ code: "invalid-response", uncertain: true });
  });

  it("ensures labels without creating existing ones and handles a concurrent creation", async () => {
    let gets = 0;
    let posts = 0;
    const runner: GhRunner = async (_binary, args) => {
      if (args[1].endsWith("/labels/factory%20work")) {
        if (++gets === 1) throw new Error("HTTP 404: Not Found");
        return JSON.stringify({ name: "factory work" });
      }
      posts++;
      throw new Error("HTTP 422: name already exists");
    };
    const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner });
    await client.ensureLabel("factory work");
    await client.ensureLabel("factory work");
    expect({ gets, posts }).toEqual({ gets: 3, posts: 1 });
  });

  it("distinguishes definitive write failures from ambiguous outcomes", async () => {
    for (const [failure, code] of [
      [Object.assign(new Error("not found"), { code: "ENOENT" }), "gh-missing"],
      [new Error("HTTP 401: authentication required"), "gh-unauthenticated"],
      [new Error("HTTP 422: validation failed"), "rejected"],
    ] as const) {
      const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => { throw failure; } });
      await expect(client.addLabel(1, "factory")).rejects.toMatchObject({ code, uncertain: false });
    }
  });

  it("does not interpret or expose process argv when a write is interrupted", async () => {
    for (const stderr of ["", "HTTP 404: not found"]) {
      const error = Object.assign(new Error("Command failed: gh api secret-body HTTP 404"), {
        cmd: "gh api secret-body HTTP 404", stderr, killed: true, signal: "SIGTERM", code: null,
      });
      const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => { throw error; } });
      try {
        await client.createIssue("secret-body HTTP 404", "details", "factory");
        throw new Error("expected rejection");
      } catch (caught) {
        expect(caught).toMatchObject({ code: "unknown", uncertain: true });
        expect((caught as Error).message).not.toContain("secret-body");
      }
    }
  });

  it("uses stderr and structured facts for process failures", async () => {
    for (const [failure, expected, uncertain] of [
      [Object.assign(new Error("Command failed: secret HTTP 404"), { cmd: "secret HTTP 404", stderr: "", code: 1 }), "unknown", true],
      [Object.assign(new Error("Command failed: secret"), { cmd: "secret", stderr: "HTTP 422: validation failed", code: 1 }), "rejected", false],
      [Object.assign(new Error("spawn secret ENOENT"), { cmd: "secret", stderr: "", code: "ENOENT" }), "gh-missing", false],
      [Object.assign(new Error("Command failed: secret"), { cmd: "secret", stderr: "HTTP 401: authentication required", code: 1 }), "gh-unauthenticated", false],
    ] as const) {
      const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => { throw failure; } });
      try {
        await client.addLabel(1, "factory");
        throw new Error("expected rejection");
      } catch (caught) {
        expect(caught).toMatchObject({ code: expected, uncertain });
        expect((caught as Error).message).not.toContain("secret");
      }
    }
  });

  it("rejects incomplete issue responses", async () => {
    for (const field of ["created_at", "body", "labels", "number"] as const) {
      const row = { ...issue(1) } as Record<string, unknown>;
      delete row[field];
      const client = createGithubClient({ repository: "owner/repo", cwd: "/project", runner: async () => JSON.stringify(row) });
      await expect(client.createIssue("title", "body", "factory")).rejects.toMatchObject({ code: "invalid-response", uncertain: true });
    }
  });
});

it("verifies GitHub replies before reporting a duplicate comment and close", async () => {
  const { client, calls } = fake({
    "repos/owner/repo/issues/9/comments": { id: 21, body: "Duplicate of #3" },
    "repos/owner/repo/issues/9": { ...issue(9), state: "closed" },
  });
  await client.addComment(9, "Duplicate of #3");
  await client.closeDuplicate(9);
  expect(calls[0]).toContain("body=Duplicate of #3");
  expect(calls[1]).toEqual(expect.arrayContaining(["PATCH", "state=closed"]));
  await expect(client.addComment(9, "Different")).rejects.toMatchObject({ uncertain: true });
  await expect(client.closeDuplicate(7)).rejects.toMatchObject({ uncertain: true });
});
