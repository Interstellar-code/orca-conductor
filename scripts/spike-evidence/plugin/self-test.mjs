import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createProbes } from "./worker.mjs";

const plugin = dirname(fileURLToPath(import.meta.url));
const scope = await mkdtemp(join(tmpdir(), "conductor-spike-test-"));
const root = join(scope, "evidence");
const outside = join(scope, "outside.png");
const secrets = new Map();
const values = new Set();
const argsSeen = [];
const logs = [];
const results = [];
const testItem = "conductor-spike-jev";
const preexisting = "synthetic preexisting value";
let keychain = null;
let failRead = null;
let raceKeychainAdd = false;

function execFile(file, args, options, callback) {
  if (typeof options === "function") callback = options;
  argsSeen.push([file, ...args]);
  assert.equal(file, "/usr/bin/security");
  assert.deepEqual(args, ["-i"]);
  return { stdin: { end(input) {
    const command = String(input).trim();
    const prefix = "-s conductor-spike-jev -a conductor-spike-jev";
    let stdout = "";
    let stderr = "";
    if (command.startsWith("add-generic-password ")) {
      const match = command.match(/^add-generic-password -s conductor-spike-jev -a conductor-spike-jev -w (?:"([^"]*)"|'([^']*)'|(\S+))$/);
      assert.ok(match, "one add command with fixed service and account");
      const value = match[1] ?? match[2] ?? match[3];
      values.add(value);
      if (raceKeychainAdd) keychain = preexisting;
      if (keychain !== null) stderr = "security: SecKeychainAddGenericPassword: The specified item already exists in the keychain.";
      else keychain = value;
    } else if (command === `find-generic-password ${prefix} -w` || command === `find-generic-password ${prefix}`) {
      if (failRead === "keychain") {
        failRead = null;
        stderr = "security: User interaction is not allowed.";
      } else if (keychain === null) {
        stderr = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.";
      } else {
        stdout = command.endsWith(" -w") ? `${keychain}\n` : "keychain item exists\n";
      }
    } else if (command === `delete-generic-password ${prefix}`) {
      if (keychain === null) stderr = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.";
      keychain = null;
    } else {
      assert.fail("unexpected security command");
    }
    queueMicrotask(() => callback(null, stdout, stderr));
  } } };
}

async function hostCall(method, params) {
  switch (method) {
    case "secrets.protection":
      assert.deepEqual(params, {});
      return { status: "os-keyring" };
    case "secrets.set":
      assert.equal(typeof params.key, "string");
      assert.equal(typeof params.value, "string");
      values.add(params.value);
      secrets.set(params.key, params.value);
      return { ok: true };
    case "secrets.get":
      assert.equal(typeof params.key, "string");
      if (failRead === "orca") {
        failRead = null;
        throw new Error("synthetic read denied");
      }
      return { value: secrets.get(params.key) ?? null };
    case "secrets.delete":
      assert.equal(typeof params.key, "string");
      secrets.delete(params.key);
      return { ok: true };
    default:
      assert.fail(`unexpected host call: ${method}`);
  }
}

const create = () => createProbes({ root, execFile, hostCall, log: (...args) => logs.push(args) });
const record = async (promise) => {
  const result = await promise;
  results.push(result);
  return result;
};

async function assertNoSecretsInFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await assertNoSecretsInFiles(path);
    else if (entry.isFile()) {
      const content = await readFile(path);
      for (const value of values) assert.equal(content.includes(Buffer.from(value)), false, "secret in file");
    }
  }
}

try {
  await mkdir(root);
  await writeFile(outside, "outside");
  await writeFile(join(root, "wrong.txt"), "not an image");
  await symlink(outside, join(root, "escape.png"));

  const manifest = JSON.parse(await readFile(join(plugin, "orca-plugin.json"), "utf8"));
  assert.equal(manifest.id, "conductor-spike-evidence");
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.execution, "trusted-worker");
  assert.deepEqual(manifest.capabilities.map(({ kind }) => kind).sort(), ["secrets:own", "workspace:read", "workspace:write"]);
  assert.deepEqual(manifest.contributes.panels, [{ id: "evidence-spike", title: "Evidence Spike", icon: "activity", entry: "panel.html" }]);
  assert.equal(manifest.main, "worker.mjs");

  let probes = create();
  keychain = preexisting;
  secrets.set(testItem, preexisting);
  const assertPreexisting = () => {
    assert.equal(keychain, preexisting);
    assert.equal(secrets.get(testItem), preexisting);
  };
  for (const store of ["keychain", "orca"]) {
    const refused = await record(probes.storeKey({ store }));
    assert.match(refused.stored.error?.message, /already exists/);
  }
  assertPreexisting();
  // A non-overwriting Keychain add can still lose a race after the absence check.
  keychain = null;
  raceKeychainAdd = true;
  const duplicate = await record(probes.storeKey({ store: "keychain" }));
  raceKeychainAdd = false;
  assert.match(duplicate.stored.error?.stderr, /already exists/);
  assert.deepEqual((await readdir(root)).filter((name) => name.endsWith(".sha256")), []);
  assertPreexisting();
  for (const store of ["keychain", "orca"]) {
    const untouched = await record(create().readAndDeleteKey({ store }));
    assert.match(untouched.deleted.answer?.skipped, /No confirmed spike ownership/);
  }
  assertPreexisting();
  const preexistingCleanup = await record(create().cleanupKeys({}));
  assert.equal(preexistingCleanup.keychain.absent, false);
  assert.equal(preexistingCleanup.orca.absent, false);
  assertPreexisting();
  keychain = null;
  secrets.clear();

  for (const store of ["keychain", "orca"]) {
    const stored = await record(probes.storeKey({ store }));
    assert.ok(stored.stored.answer, `${store} store succeeds`);
    assert.deepEqual(JSON.parse(JSON.stringify(stored)), stored, `${store} reply must survive Orca's JSON bridge`);
    assert.equal(stored.stored.error, undefined);
    probes = create();
    const read = await record(probes.readAndDeleteKey({ store }));
    assert.equal(read.read.answer.matches, true, `${store} survives restart`);
    assert.ok(read.deleted.answer, `${store} is deleted`);
    assert.equal(keychain, null);
    assert.equal(secrets.size, 0);

    const again = await record(probes.storeKey({ store }));
    assert.ok(again.stored.answer);
    failRead = store;
    const failed = await record(create().readAndDeleteKey({ store }));
    assert.ok(failed.read.error, `${store} read error is reported`);
    assert.ok(failed.deleted.answer, `${store} is deleted even after read failure`);
    assert.equal(keychain, null);
    assert.equal(secrets.size, 0);
  }

  for (const store of ["keychain", "orca"]) assert.ok((await record(probes.storeKey({ store }))).stored.answer);
  const cleaned = await record(create().cleanupKeys({}));
  assert.equal(cleaned.keychain.absent, true);
  assert.equal(cleaned.orca.absent, true);
  assert.equal(keychain, null);
  assert.equal(secrets.size, 0);
  const cleanedAgain = await record(create().cleanupKeys({}));
  assert.equal(cleanedAgain.keychain.absent, true);
  assert.equal(cleanedAgain.orca.absent, true);

  for (const store of ["keychain", "orca"]) assert.ok((await record(probes.storeKey({ store }))).stored.answer);
  keychain = preexisting;
  secrets.set(testItem, preexisting);
  const replaced = await record(create().cleanupKeys({}));
  assert.match(replaced.keychain.deleted.answer?.skipped, /changed/);
  assert.match(replaced.orca.deleted.answer?.skipped, /changed/);
  assertPreexisting();

  for (const path of [outside, join(root, "escape.png"), join(root, "wrong.txt")]) {
    await assert.rejects(() => probes.resize({ path }));
    await assert.rejects(() => probes.openPath({ path, workspaceId: "scratch" }));
  }
  assert.ok(values.size >= 2, "both stores received generated values");
  for (const value of values) {
    for (const character of ["+", "/", "="]) assert.ok(value.includes(character), "synthetic value includes base64 special characters");
    assert.equal(JSON.stringify(argsSeen).includes(value), false, "secret in process arguments");
    assert.equal(JSON.stringify(logs).includes(value), false, "secret in logs");
    assert.equal(JSON.stringify(results).includes(value), false, "secret in probe result");
  }
  await assertNoSecretsInFiles(scope);
  console.log("Plugin self-test passed.");
} finally {
  await rm(scope, { recursive: true, force: true });
}
