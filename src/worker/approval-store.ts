import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { ApprovalError, ApprovalRecordSchema, canonicalJson, type ApprovalRecord, type ApprovalKind } from "../shared/approvals";
import { validateFactoryPaths, validateStateFile, workLockDir } from "../shared/paths";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, WorkLockBusyError, type WorkLockOptions } from "./work-lock";
import { holdsFlowLease, type FlowLease } from "./work-items";

const recordName = /^APR-[0-9a-f]{8}\.json$/;
const hexKey = /^[0-9a-f]{64}$/;

export type UnsignedApprovalRecord = { [K in ApprovalKind]: Omit<Extract<ApprovalRecord, { kind: K }>, "mac"> }[ApprovalKind];

interface WriteIntent {
  /** Persist the exact signed record in the journal before publishing it. */
  prepare?(record: ApprovalRecord): Promise<void>;
  /** Replaying a journal requires the original namespace key and unchanged signed fields. */
  expectedMac?: string;
}

export interface LockedApprovalStore {
  get(id: string): Promise<ApprovalRecord | undefined>;
  list(): Promise<ApprovalRecord[]>;
  write(record: UnsignedApprovalRecord, intent?: WriteIntent): Promise<ApprovalRecord>;
}

async function checked<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    // A busy lock is not damage: say so, so the owner retries instead of inspecting the store (#122).
    if (error instanceof WorkLockBusyError) throw new ApprovalError("APPROVAL_LOCK_BUSY");
    // Never return file paths, parse errors, key material or unauthenticated record fields.
    throw new ApprovalError("APPROVAL_UNREADABLE");
  }
}

function checkPrivate(stat: { uid: number; mode: number }, mode: number): void {
  const uid = process.getuid?.();
  if (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o777) !== mode)) throw new ApprovalError("APPROVAL_UNREADABLE");
}

async function readPrivateFile(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new ApprovalError("APPROVAL_UNREADABLE");
    checkPrivate(stat, 0o600);
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

function macFor(key: Buffer, record: UnsignedApprovalRecord): Buffer {
  return createHmac("sha256", key).update(canonicalJson(record)).digest();
}

export class ApprovalStore {
  private readonly folder: string;
  private readonly keyPath: string;

  constructor(private readonly dir: string, private readonly lockOptions: WorkLockOptions = {}) {
    this.folder = join(dir, "approvals");
    this.keyPath = join(dir, "approvals.key");
  }

  /** The service holds this same work lock across record, transition and outbox changes. */
  async withLock<T>(operation: (store: LockedApprovalStore) => Promise<T>): Promise<T> {
    const lock = await checked(() => acquireWorkLock(this.dir, this.lockOptions));
    try {
      return await operation(this.port());
    } finally {
      await checked(() => lock.release());
    }
  }

  /** Join the item transaction without reacquiring its namespace lock. */
  underFlowLock(lease: FlowLease): LockedApprovalStore {
    const path = workLockDir(this.dir);
    const verify = () => {
      if (!holdsFlowLease(lease, path)) throw new ApprovalError("APPROVAL_UNREADABLE");
    };
    verify();
    return this.port(verify);
  }

  private port(verify?: () => void): LockedApprovalStore {
    return {
      get: (recordId) => checked(() => { verify?.(); return this.get(recordId); }),
      list: () => checked(() => { verify?.(); return this.list(); }),
      write: (record, intent) => checked(() => { verify?.(); return this.write(record, intent); }),
    };
  }

  private readonly reported = new Map<string, string>();

  /** Files the store has skipped, as "name: why", for the panel and tests. */
  skipped(): string[] {
    return [...this.reported].map(([name, why]) => `${name}: ${why}`).sort();
  }

  private skip(name: string, why: string): void {
    if (this.reported.get(name) === why) return;
    this.reported.set(name, why);
    this.lockOptions.log?.(`approvals: skipped ${JSON.stringify(name)}, it ${why}.`);
  }

  private async names(): Promise<string[]> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "approvals")) return [];
    const stat = await lstat(this.folder);
    if (!stat.isDirectory()) throw new ApprovalError("APPROVAL_UNREADABLE");
    checkPrivate(stat, 0o700);
    // A file that is not an approval record (a stray .DS_Store, an editor backup) is reported by name and skipped:
    // it can never grant anything, because a record is trusted only after its MAC verifies (#122).
    const names = await readdir(this.folder);
    for (const name of names) if (!recordName.test(name)) this.skip(name, "is not an approval record");
    return names.filter((name) => recordName.test(name));
  }

  private async key(hasRecords: boolean, create: boolean): Promise<Buffer | undefined> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir)) throw new ApprovalError("APPROVAL_UNREADABLE");
    if (validateStateFile(this.keyPath)) {
      const hex = await readPrivateFile(this.keyPath);
      if (!hexKey.test(hex) || hex.length !== 64) throw new ApprovalError("APPROVAL_UNREADABLE");
      return Buffer.from(hex, "hex");
    }
    if (hasRecords) throw new ApprovalError("APPROVAL_UNREADABLE");
    if (!create) return undefined;
    const key = randomBytes(32);
    await writeAtomic(this.keyPath, key.toString("hex"));
    return key;
  }

  private async read(name: string, key: Buffer): Promise<ApprovalRecord> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "approvals", name)) throw new ApprovalError("APPROVAL_UNREADABLE");
    const record = ApprovalRecordSchema.parse(JSON.parse(await readPrivateFile(join(this.folder, name))));
    const { mac, ...fields } = record;
    if (`${record.id}.json` !== name || !timingSafeEqual(Buffer.from(mac, "hex"), macFor(key, fields))) {
      throw new ApprovalError("APPROVAL_UNREADABLE");
    }
    return record;
  }

  private async get(id: string): Promise<ApprovalRecord | undefined> {
    const name = `${id}.json`;
    if (!recordName.test(name)) return undefined;
    const names = await this.names();
    const key = await this.key(names.length > 0, false);
    return key && names.includes(name) ? this.read(name, key) : undefined;
  }

  private async list(): Promise<ApprovalRecord[]> {
    const names = await this.names();
    const key = await this.key(names.length > 0, false);
    const records: ApprovalRecord[] = [];
    // A record-named file that fails its checks stays an error: that is tampering or damage, not a stray file.
    if (key) for (const name of names) records.push(await this.read(name, key));
    return records;
  }

  private async write(fields: UnsignedApprovalRecord, intent?: WriteIntent): Promise<ApprovalRecord> {
    const name = `${fields.id}.json`;
    if (!recordName.test(name)) throw new ApprovalError("APPROVAL_UNREADABLE");
    const names = await this.names();
    const key = await this.key(names.length > 0, intent?.expectedMac === undefined);
    if (!key) throw new ApprovalError("APPROVAL_UNREADABLE");
    if (names.includes(name)) await this.read(name, key);
    const record = ApprovalRecordSchema.parse({ ...fields, mac: macFor(key, fields).toString("hex") });
    if (intent?.expectedMac !== undefined && intent.expectedMac !== record.mac) throw new ApprovalError("APPROVAL_UNREADABLE");
    await intent?.prepare?.(record);
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "approvals")) {
      await mkdir(this.folder, { mode: 0o700 });
    }
    // Keep staging outside approvals: an interrupted temporary write must not become a foreign record.
    const staged = join(this.dir, "approval-record.pending");
    validateStateFile(staged);
    await writeAtomic(staged, canonicalJson(record));
    validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "approvals", name);
    await rename(staged, join(this.folder, name));
    return record;
  }
}
