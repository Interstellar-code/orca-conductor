import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateStateFile } from "../shared/paths";

/** What the owner-code lockout needs to survive a worker restart (#119). */
export interface LockoutState {
  failures: number;
  lockLevel: number;
  lockedUntil: number;
  lastLockAt: number;
  lastFailureAt: number;
}

export type LockoutLoad = { state: LockoutState | null } | { damaged: string };

export interface LockoutPersistence {
  load(): LockoutLoad;
  save(state: LockoutState): void;
}

const FIELDS = ["failures", "lockLevel", "lockedUntil", "lastLockAt", "lastFailureAt"] as const;

/** One small private file in the state folder. An unreadable file is reported, never read as "no lockout". */
export function lockoutFile(dir: string, log?: (message: string) => void): LockoutPersistence {
  const file = join(dir, "owner-lockout.json");
  return {
    load() {
      try {
        if (!validateStateFile(file)) return { state: null };
        const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
        const record = parsed as Record<string, unknown>;
        if (!record || typeof record !== "object" || FIELDS.some((field) => !Number.isFinite(record[field]) || (record[field] as number) < 0)) {
          return { damaged: "the lockout file has unexpected content" };
        }
        return { state: Object.fromEntries(FIELDS.map((field) => [field, record[field] as number])) as unknown as LockoutState };
      } catch (error) {
        return { damaged: `the lockout file could not be read: ${String(error)}` };
      }
    },
    save(state) {
      const temp = `${file}.${process.pid}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
        renameSync(temp, file);
      } catch (error) {
        log?.(`owner lockout: could not save ${file}: ${String(error)}`);
        if (existsSync(temp)) try { unlinkSync(temp); } catch { /* best effort */ }
      }
    },
  };
}
