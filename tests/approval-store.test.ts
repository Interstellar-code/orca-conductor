import { chmod, copyFile, link, lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalStore, type UnsignedApprovalRecord } from "../src/worker/approval-store";

const at = "2026-12-10T12:00:00.000Z";
const record: UnsignedApprovalRecord = {
  version: 1,
  id: "APR-deadbeef",
  kind: "brief",
  principal: { type: "owner", via: "panel", osUser: "owner" },
  authority: { policy: "owner-v1", allows: ["confirm-brief"] },
  scope: { repo: "repo" },
  briefDigest: `sha256:${"a".repeat(64)}`,
  grantedAt: at,
  expiresAt: "2026-12-11T12:00:00.000Z",
  status: "granted",
  usedBy: null,
  history: [{ at, action: "approval-granted", by: "owner", note: "" }],
};
const unreadable = { code: "APPROVAL_UNREADABLE" };
let root: string;
let dir: string;
let folder: string;
let file: string;
let key: string;
let store: ApprovalStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-approvals-"));
  dir = join(root, "local");
  folder = join(dir, "approvals");
  file = join(folder, `${record.id}.json`);
  key = join(dir, "approvals.key");
  store = new ApprovalStore(dir, { stateRoot: root });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

const save = () => store.withLock((locked) => locked.write(record));
const get = (id = record.id) => store.withLock((locked) => locked.get(id));
const list = () => store.withLock((locked) => locked.list());

describe("private approval store", () => {
  it("round-trips an authenticated record through a fresh store and keeps private permissions", async () => {
    expect(await list()).toEqual([]);
    expect(await get("../approvals.key")).toBeUndefined();
    const signed = await save();
    expect(signed.mac).toMatch(/^[0-9a-f]{64}$/);
    const reopened = new ApprovalStore(dir, { stateRoot: root });
    expect(await reopened.withLock((locked) => locked.list())).toEqual([signed]);
    if (process.getuid) {
      expect((await lstat(folder)).mode & 0o777).toBe(0o700);
      expect((await lstat(file)).mode & 0o777).toBe(0o600);
      expect((await lstat(key)).mode & 0o777).toBe(0o600);
    }
  });

  it("prepares the signed intent before publishing and resumes only that exact record", async () => {
    let mac = "";
    await expect(store.withLock((locked) => locked.write(record, {
      async prepare(signed) {
        mac = signed.mac;
        throw new Error("interrupted");
      },
    }))).rejects.toMatchObject(unreadable);
    expect(await get()).toBeUndefined();
    await expect(store.withLock((locked) => locked.write({ ...record, scope: { repo: "elsewhere" } }, { expectedMac: mac }))).rejects.toMatchObject(unreadable);
    expect(await get()).toBeUndefined();
    const restored = await store.withLock((locked) => locked.write(record, { expectedMac: mac }));
    expect(await get()).toEqual(restored);
  });

  it("never rewrites an edited record or issues past a missing signing key", async () => {
    const signed = await save();
    const edited = JSON.stringify({ ...signed, scope: { repo: "different" } });
    await writeFile(file, edited);
    await expect(get()).rejects.toMatchObject(unreadable);
    await expect(save()).rejects.toMatchObject(unreadable);
    expect(await readFile(file, "utf8")).toBe(edited);
    await rm(key);
    await expect(list()).rejects.toMatchObject(unreadable);
    await expect(save()).rejects.toMatchObject(unreadable);
    await expect(lstat(key)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed on a foreign file without deleting it", async () => {
    await save();
    const foreign = join(folder, "undo.json");
    await writeFile(foreign, "foreign");
    await expect(list()).rejects.toMatchObject(unreadable);
    await expect(get()).rejects.toMatchObject(unreadable);
    expect(await readFile(foreign, "utf8")).toBe("foreign");
  });

  it("rejects a valid record transplanted from another namespace", async () => {
    await save();
    const foreignDir = join(root, "foreign");
    const foreign = new ApprovalStore(foreignDir, { stateRoot: root });
    await foreign.withLock((locked) => locked.write(record));
    await copyFile(file, join(foreignDir, "approvals", `${record.id}.json`));
    await expect(foreign.withLock((locked) => locked.get(record.id))).rejects.toMatchObject(unreadable);
  });

  it.skipIf(process.platform === "win32")("rejects linked records, keys and folders", async () => {
    await save();
    const outside = join(root, "outside");
    await link(file, outside);
    await expect(get()).rejects.toMatchObject(unreadable);
    await rm(file);
    await symlink(outside, file);
    await expect(get()).rejects.toMatchObject(unreadable);
    await rm(file);
    await link(key, join(root, "outside-key"));
    await expect(save()).rejects.toMatchObject(unreadable);
    await rm(folder, { recursive: true });
    await symlink(root, folder, "dir");
    await expect(list()).rejects.toMatchObject(unreadable);
  });

  it.skipIf(!process.getuid)("rejects overly broad modes and a foreign owner", async () => {
    await save();
    await chmod(file, 0o644);
    await expect(get()).rejects.toMatchObject(unreadable);
    await chmod(file, 0o600);
    await chmod(folder, 0o755);
    await expect(list()).rejects.toMatchObject(unreadable);
    await chmod(folder, 0o700);
    const noRootCheck = new ApprovalStore(dir);
    const uid = process.getuid!();
    vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    await expect(noRootCheck.withLock((locked) => locked.list())).rejects.toMatchObject(unreadable);
  });
});
