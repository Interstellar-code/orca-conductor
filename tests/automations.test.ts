import { describe, expect, it, vi } from "vitest";
import { automationSpecs, ensureAutomations, type AutomationPort, type VerifiedOwnerSetup } from "../src/worker/automations";

const settings = {
  executable: "/opt/conductor tools/bin/orca-conductor",
  project: "project's id",
  repository: "owner/repo",
  label: "factory",
  sweepMinutes: 7,
  runner: "Claude / Sonnet / low",
};

const specs = automationSpecs(settings);
const ownerSetup: VerifiedOwnerSetup = {
  ...settings,
  listener: "verified worker listener",
  ownerContext: "owner project",
  profile: "verified profile",
  observedFiring: "observed recurring firing",
  steps: "Verified owner installation steps for the selected project and repository",
};

describe("intake automations", () => {
  it("specifies the selected project, repository, cadence, runner and absolute executable", () => {
    expect(specs).toEqual([
      {
        name: "Intake sweep", trigger: "Every 7 min",
        precheck: "'/opt/conductor tools/bin/orca-conductor' factory pending --project 'project'\\''s id'",
        command: "'/opt/conductor tools/bin/orca-conductor' intake sweep --project 'project'\\''s id'",
        runs: settings.runner,
      },
      {
        name: "GitHub label trigger", trigger: "github.labeled repository=owner/repo label=factory",
        precheck: null,
        command: "'/opt/conductor tools/bin/orca-conductor' intake sweep --project 'project'\\''s id'",
        runs: settings.runner,
      },
    ]);
    expect(() => automationSpecs({ ...settings, executable: "orca-conductor" })).toThrow(/absolute/);
  });

  it("probes and creates only the scheduled sweep for a manual-only project", async () => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue({ kind: "supported", value: [] }),
      create: vi.fn().mockResolvedValue({ kind: "supported", value: ["Intake sweep"] }),
    };
    const result = await ensureAutomations({ ...settings, repository: null }, { port, create: true });
    expect(port.list).toHaveBeenCalledWith([specs[0]]);
    expect(port.create).toHaveBeenCalledWith([specs[0]]);
    expect(result.automations.map(({ name, status }) => [name, status])).toEqual([
      ["Intake sweep", "created"], ["GitHub label trigger", "unconfigured"],
    ]);
    expect(result.reason).toBeUndefined();
  });

  it("probes without creating and represents existing and missing rows", async () => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue({ kind: "supported", value: ["Intake sweep"] }),
      create: vi.fn(),
    };
    const result = await ensureAutomations(settings, { port });
    expect(result.automations.map((row) => row.status)).toEqual(["exists", "missing"]);
    expect(port.list).toHaveBeenCalledWith(specs);
    expect(port.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "supported", value: ["Intake sweep"] }, ["exists", "missing"]],
    [{ kind: "unsupported" }, ["unknown", "unknown"]],
  ])("reports verified owner steps or unverified setup on a read-only %j probe", async (probe, statuses) => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue(probe), create: vi.fn(),
    };
    const unverified = await ensureAutomations(settings, { create: false, port });
    expect(unverified.automations.map((row) => row.status)).toEqual(statuses);
    expect(unverified.reason).toBe("Automation setup is unverified.");
    const verified = await ensureAutomations(settings, { create: false, port, ownerSetup });
    expect(verified.automations.map((row) => row.status)).toEqual(statuses);
    expect(verified.reason).toBe(ownerSetup.steps);
    expect(port.create).not.toHaveBeenCalled();
  });

  it("does not print setup steps when both automations already exist", async () => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue({ kind: "supported", value: specs.map(({ name }) => name) }), create: vi.fn(),
    };
    expect((await ensureAutomations(settings, { create: false, port, ownerSetup })).reason).toBeUndefined();
    expect(port.create).not.toHaveBeenCalled();
  });

  it("creates only missing rows through the injected supported port", async () => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue({ kind: "supported", value: ["Intake sweep"] }),
      create: vi.fn().mockResolvedValue({ kind: "supported", value: ["GitHub label trigger"] }),
    };
    const result = await ensureAutomations(settings, { create: true, port });
    expect(port.create).toHaveBeenCalledWith([specs[1]]);
    expect(result.automations.map((row) => row.status)).toEqual(["exists", "created"]);
    expect(result.reason).toBeUndefined();
  });

  it("defaults to unverified rather than inventing a live installation", async () => {
    const result = await ensureAutomations(settings, { create: true });
    expect(result.automations.map((row) => row.status)).toEqual(["unknown", "unknown"]);
    expect(result.reason).toMatch(/unverified/i);
  });

  it("provides only complete, matching, verified owner steps", async () => {
    expect((await ensureAutomations(settings, { create: true, ownerSetup })).reason).toBe(ownerSetup.steps);
    for (const change of [{ listener: "" }, { observedFiring: "" }, { profile: "" }, { ownerContext: "" }, { repository: "other/repo" }, { label: "other" }, { sweepMinutes: 5 }, { runner: "other" }, { executable: "/other" }, { project: "other" }]) {
      expect((await ensureAutomations(settings, { create: true, ownerSetup: { ...ownerSetup, ...change } })).reason).toMatch(/unverified/i);
    }
  });

  it("preserves probe and creation failures without claiming setup", async () => {
    const port: AutomationPort = {
      list: vi.fn().mockResolvedValue({ kind: "error", message: "probe failed" }),
      create: vi.fn(),
    };
    expect((await ensureAutomations(settings, { create: false, port, ownerSetup })).reason).toBe("probe failed");
    expect((await ensureAutomations(settings, { create: true, port, ownerSetup })).reason).toBe("probe failed");
    expect(port.create).not.toHaveBeenCalled();
    port.list = vi.fn().mockResolvedValue({ kind: "supported", value: [] });
    port.create = vi.fn().mockRejectedValue(new Error("create failed"));
    expect((await ensureAutomations(settings, { create: true, port, ownerSetup })).reason).toBe("create failed");
    port.create = vi.fn().mockResolvedValue({ kind: "supported", value: ["Intake sweep"] });
    expect((await ensureAutomations(settings, { create: true, port })).reason).toMatch(/did not confirm/);
  });
});
