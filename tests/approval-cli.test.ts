import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ownerTerminalAllowed, requestOwnerAction } from "../src/cli/orca-conductor";
import type { ShimRequest } from "../src/shared/ipc";
import { CLIENT_HELP } from "../src/shared/client-help";
import { APPROVALS_FIXTURES } from "./fixtures/approvals-view";
import { handleClient, handleOwnerAction, type ClientDeps } from "../src/worker/client";

const input = (command: string, value: unknown, patch: Partial<ShimRequest> = {}): ShimRequest => ({ command, input: value,
  client: true, cwd: process.cwd(), terminalId: null, workspaceId: null, userDataPath: null, ...patch,
});
const opened = { ok: true, requestId: "request", action: "grantApproval", expiresAt: "2026-12-10T12:02:00.000Z", target: "docs/plans/X.md", digest: "sha256:1a2b3c4d" } as const;
const rejected = { ok: false, code: "GRANT_FORBIDDEN", error: "Owner verification required." } as const;
const expired = { ok: false, code: "GRANT_REQUEST_EXPIRED", error: "Open another request." } as const;
const record = { id: "APR-deadbeef", kind: "plan", status: "granted", expiresAt: "2026-12-11T12:00:00.000Z" };

function registry() {
  return {
    request: vi.fn(async (_input: unknown) => opened),
    redeem: vi.fn(async (_input: unknown) => ({ ok: true as const, record })),
    refuseDirect: vi.fn(async () => rejected),
  };
}

describe("terminal owner actions", () => {
  let dir: string;
  let binary: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "conductor-owner-cli-"));
    binary = join(dir, "orca-conductor.cjs");
    await build({ entryPoints: ["src/cli/orca-conductor.ts"], bundle: true, platform: "node", format: "cjs", outfile: binary, logLevel: "silent" });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("refuses an actual non-TTY CLI process before contacting the worker", async () => {
    for (const args of [["approve", "docs/plans/X.md"], ["approve", "--list"], ["undo", "APR-deadbeef"], ["revoke", "APR-deadbeef"]]) {
      const answer = await new Promise<{ code: string | number | null | undefined; stderr: string }>((resolve) => {
        execFile(process.execPath, [binary, ...args], { timeout: 2_500, env: { PATH: process.env.PATH } }, (error, _stdout, stderr) => resolve({ code: error?.code, stderr }));
      });
      expect(answer).toMatchObject({ code: 1, stderr: expect.stringContaining("GRANT_FORBIDDEN") });
    }
  });

  it("refuses every Orca agent marker even when stdin is interactive", () => {
    expect(ownerTerminalAllowed(true, {})).toBe(true);
    expect(ownerTerminalAllowed(false, {})).toBe(false);
    for (const name of ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_SESSION_ID", "AGENT_TEAM_SOCKET", "ORCA_SHARED_TOOL_PROCESS_PROVIDER", "ORCA_AGENT_SESSION_TOOL_TOKEN"]) {
      expect(ownerTerminalAllowed(true, { [name]: "agent" })).toBe(false);
    }
  });

  it("normalizes CLI approval and project flags, and refuses generic direct actions", async () => {
    const owner = registry();
    const req = input("owner-action-request", { verb: "approve", args: ["docs/plans/X.md", "--phase", "2", "--entry", "HEAD~1", "--ttl", "4h", "--project", "repo"] });
    await expect(handleOwnerAction(req, owner)).resolves.toMatchObject({ isError: false, data: opened });
    expect(owner.request).toHaveBeenCalledWith({ action: "grantApproval", input: { planPath: "docs/plans/X.md", phase: 2, entry: "HEAD~1", ttlMs: 14_400_000, projectId: "repo" } });
    await expect(handleOwnerAction(input("approve", { args: ["docs/plans/X.md"] }), owner)).resolves.toMatchObject({ isError: true, data: rejected });
    await expect(handleOwnerAction(input("approval", {}, { client: false, terminalId: "agent" }), owner)).resolves.toMatchObject({ isError: true, data: rejected });
    await expect(handleOwnerAction({ ...req, terminalId: "agent" }, owner)).resolves.toMatchObject({ isError: true, data: rejected });
    await expect(handleOwnerAction({ ...req, client: false }, owner)).resolves.toMatchObject({ isError: true, data: rejected });
    expect(owner.request).toHaveBeenCalledTimes(1);
    expect(CLIENT_HELP).toMatch(/code.*Conductor panel/i);
  });

  it("uses the same challenge for withdrawals while keeping approval lookups read-only", async () => {
    const owner = registry();
    for (const [verb, action] of [["revoke", "revokeApproval"], ["undo", "undoApproval"]]) {
      await handleOwnerAction(input("owner-action-request", { verb, args: ["APR-deadbeef", "--project", "repo"] }), owner);
      expect(owner.request).toHaveBeenLastCalledWith({ action, input: { approvalId: "APR-deadbeef", projectId: "repo" } });
    }
    const lookup = { planPath: "docs/plans/X.md", phase: null, projectId: "repo" };
    const api = {
      approvalFor: vi.fn<ClientDeps["api"]["approvalFor"]>(async () => null),
      approvalRecords: vi.fn<ClientDeps["api"]["approvalRecords"]>(async () => []),
    };
    const deps: ClientDeps = { api: api as unknown as ClientDeps["api"], lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] };
    const read = input("approval-for", lookup);
    expect(handleOwnerAction(read, owner)).toBeUndefined();
    await expect(handleClient(read, deps)).resolves.toMatchObject({ isError: false, data: { record: null } });
    await expect(handleClient(input("approval-records", { args: ["--project", "repo"] }), deps)).resolves.toMatchObject({ isError: false, data: { records: [] } });
    expect(api.approvalFor).toHaveBeenCalledWith(lookup);
    expect(api.approvalRecords).toHaveBeenCalledWith({ projectId: "repo" });
    expect(owner.redeem).not.toHaveBeenCalled();
  });

  it("passes request identity and the TTY code only and prints the approved id and expiry", async () => {
    const owner = registry();
    const send = vi.fn(async (command: string, body: unknown) => (await handleOwnerAction(input(command, body), owner))!);
    const prompt = vi.fn(async () => "701825");
    const report = vi.fn();
    const result = await requestOwnerAction({ verb: "approve", args: ["docs/plans/X.md"] }, { send, prompt, report });
    expect(result).toMatchObject({ isError: false, text: expect.stringMatching(/APR-deadbeef.+2026-12-11/) });
    expect(send.mock.calls[1]).toEqual(["owner-action-redeem", { requestId: "request", code: "701825" }]);
    expect(owner.redeem).toHaveBeenCalledWith({ requestId: "request", code: "701825" });
    expect(JSON.stringify([...report.mock.calls, result])).not.toContain("701825");
  });

  it("sends an explicit retry model through the owner challenge, never through an agent", async () => {
    const owner = registry();
    const card = APPROVALS_FIXTURES.sidebar.cards[0];
    const api = { approvals: vi.fn(async () => ({ ...APPROVALS_FIXTURES.sidebar,
      scope: { projectId: null, allProjects: true, reason: null } })) } as unknown as Pick<ClientDeps["api"], "approvals">;
    const args = ["retry", card.id, "--model", "claude:sonnet", "--all-projects"];
    const send = vi.fn(async (command: string, body: unknown) => (await handleOwnerAction(input(command, body), owner, api))!);
    const result = await requestOwnerAction({ verb: "approvals", args }, {
      send, prompt: async () => "701825", report: () => undefined,
    });
    expect(result).toMatchObject({ isError: false });
    expect(owner.request).toHaveBeenCalledWith({ action: "retryCard", input: {
      allProjects: true, cardId: card.id, revision: card.revision, model: "claude:sonnet",
    } });
    expect(owner.redeem).toHaveBeenCalledWith({ requestId: "request", code: "701825" });
    await expect(handleOwnerAction(input("approvals", { args }, { client: false, terminalId: "agent" }), owner, api))
      .resolves.toMatchObject({ isError: true, data: rejected });
    expect(owner.request).toHaveBeenCalledOnce();
  });

  it("reports wrong codes without reopening and stops when the request expires", async () => {
    const send = vi.fn().mockResolvedValueOnce({ text: "code in Conductor panel", isError: false, data: opened })
      .mockResolvedValueOnce({ text: "Invalid code", isError: true, data: { ok: false, code: "GRANT_CODE_INVALID" } })
      .mockResolvedValueOnce({ text: expired.error, isError: true, data: expired });
    const report = vi.fn();
    const result = await requestOwnerAction({ action: "confirmBriefCard", input: { terminalId: "lead", expectedRevision: "revision" } },
      { send, prompt: vi.fn(async () => "123456"), report });
    expect(result).toMatchObject({ isError: true, data: expired });
    expect(send.mock.calls.map(([command]) => command)).toEqual(["owner-action-request", "owner-action-redeem", "owner-action-redeem"]);
  });
});
