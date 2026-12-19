import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createKeychain, securityRunner, type KeychainRunner } from "../src/worker/keychain";

it.runIf(process.platform === "darwin")("spawns without a shell, pipes the command and inherits the lock descriptor", async () => {
  const key = "fixture-key-fed-only-to-stdin";
  const fd = openSync("/dev/null", "r");
  const launch = vi.fn<NonNullable<Parameters<typeof securityRunner>[0]>>((file, args, options) => {
    expect(file).toBe("/usr/bin/security");
    expect(args).toEqual(["-i"]);
    expect(options).toMatchObject({ shell: false, stdio: ["pipe", "pipe", "pipe", fd] });
    return spawn(process.execPath, ["-e", `
      const fs = require("node:fs");
      if (!fs.fstatSync(3).isCharacterDevice()) process.exit(1);
      const input = fs.readFileSync(0, "utf8");
      if (!/^add-generic-password -U -s orca-conductor\\.jev -a default -w fixture-key-fed-only-to-stdin\\n$/.test(input)) process.exit(2);
    `], options);
  });
  try {
    expect(await createKeychain({ run: securityRunner(launch) }).set(key, fd)).toEqual({ ok: true, value: undefined });
    expect(launch).toHaveBeenCalledTimes(1);
  } finally { closeSync(fd); }
});

it("bounds oversized child output without echoing it to the caller", async () => {
  const run = securityRunner((_file, _args, options) => spawn(process.execPath, ["-e", "process.stdout.write('a'.repeat(9000))"], options));
  expect(await run({ args: ["find-generic-password"], capture: true })).toEqual({ code: null, stdout: "", stderr: "" });
});

it("uses stdin only for set and passes the held fd only for mutations", async () => {
  const key = "fake-canary+/_valid=";
  const run = vi.fn<KeychainRunner>().mockResolvedValue({ code: 0, stdout: "", stderr: "" });
  const store = createKeychain({ run, platform: "darwin" });
  expect(await store.set(` ${key}\n`, 33)).toEqual({ ok: true, value: undefined });
  run.mockResolvedValueOnce({ code: 0, stdout: `${key}\n`, stderr: "" });
  expect(await store.get()).toEqual({ ok: true, value: key });
  expect(await store.has()).toEqual({ ok: true, value: undefined });
  expect(await store.remove(33)).toEqual({ ok: true, value: undefined });
  const item = ["-s", "orca-conductor.jev", "-a", "default"];
  expect(run.mock.calls.flat()).toEqual([
    { args: ["-i"], stdin: `add-generic-password -U ${item.join(" ")} -w ${key}\n`, lockFd: 33, capture: true },
    { args: ["find-generic-password", ...item, "-w"], capture: true },
    { args: ["find-generic-password", ...item] }, { args: ["delete-generic-password", ...item], lockFd: 33 },
  ]);
});
it("limits keys and fails closed before touching Keychain off Mac", async () => {
  const run = vi.fn<KeychainRunner>();
  const store = createKeychain({ run, platform: "darwin" });
  for (const invalid of ["a".repeat(15), "a".repeat(513), "a".repeat(16) + "\nprint", "a".repeat(16) + "'"]) {
    expect(await store.set(invalid, 33)).toEqual({ ok: false, reason: "bad-key" });
  }
  const offMac = createKeychain({ run, platform: "linux" });
  expect(await Promise.all([offMac.get(), offMac.has(), offMac.remove(33), offMac.set("a".repeat(16), 33)]))
    .toEqual(Array(4).fill({ ok: false, reason: "unavailable" }));
  expect(run).not.toHaveBeenCalled();
});
it.each([
  [44, "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.", "not-found"],
  [44, "", "unavailable"],
  [1, "security: SecKeychainItemDelete: User interaction is not allowed.", "denied"],
  [0, "add-generic-password: returned 1", "unavailable"],
  [null, "error with private output", "unavailable"],
] as const)("sanitizes command failure %s %s", async (code, stderr, reason) => {
  const store = createKeychain({ run: async () => ({ code, stderr, stdout: "private output" }), platform: "darwin" });
  expect(await (code === 0 ? store.set("a".repeat(16), 33) : store.remove(33))).toEqual({ ok: false, reason });
});
