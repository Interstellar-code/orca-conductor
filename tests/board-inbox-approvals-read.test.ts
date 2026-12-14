import { describe, expect, it } from "vitest";
import { githubIssuesUrl } from "../src/worker/board-inbox-approvals-api";

describe("GitHub issue links", () => {
  it("only builds links for a validated repository and positive issue number", () => {
    expect(githubIssuesUrl("owner/repo", true, 12)).toEqual({ url: "https://github.com/owner/repo/issues/12", reason: null });
    expect(githubIssuesUrl("owner/repo", true)).toEqual({ url: "https://github.com/owner/repo/issues?q=is%3Aissue+is%3Aopen+label%3Afactory", reason: null });
    expect(githubIssuesUrl("owner/repo/../../evil", true).url).toBeNull();
    expect(githubIssuesUrl("owner/..", true).url).toBeNull();
    expect(githubIssuesUrl("owner/repo", false).url).toBeNull();
    expect(githubIssuesUrl("owner/repo", true, -1).url).toBeNull();
  });
});
