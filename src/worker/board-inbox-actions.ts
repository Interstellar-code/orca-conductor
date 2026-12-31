import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInboxActions, type InboxActions, type InboxProject, type InboxWriteApi } from "../shared/inbox-actions";
import { validateFactoryPaths } from "../shared/paths";
import type { IntakeStore } from "./intake-store";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS } from "./work-lock";

const queues = new Map<string, Promise<void>>();
const adding = new Set<string>();

function syncDirectory(dir: string) {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function createBoardInboxActions(dir: string, api: InboxWriteApi, stateRoot: string, store: Pick<IntakeStore, "addOutcome">) {
  const root = resolve(dir, "board-inbox-journal");
  const file = (key: string) => {
    const name = createHash("sha256").update(key).digest("hex") + ".json";
    validateFactoryPaths(stateRoot, dir, "board-inbox-journal", name);
    return join(root, name);
  };
  const storage = {
    getItem(key: string) {
      try { return readFileSync(file(key), "utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    },
    setItem(key: string, value: string) {
      if (!validateFactoryPaths(stateRoot, dir, "board-inbox-journal")) {
        mkdirSync(root, { mode: 0o700 });
        validateFactoryPaths(stateRoot, dir, "board-inbox-journal");
        syncDirectory(dir);
      }
      const target = file(key);
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        const fd = openSync(temp, "wx", 0o600);
        try { writeFileSync(fd, value); fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(temp, target);
        syncDirectory(root);
      } catch (error) {
        try { unlinkSync(temp); } catch { /* The staged file may not exist. */ }
        throw error;
      }
    },
    removeItem(key: string) {
      try { unlinkSync(file(key)); syncDirectory(root); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    },
  };
  const actions = createInboxActions(api, storage, {
    retainCommitted: true,
    async releaseMissing(projectId, attemptId, clear) {
      // The absence check and release share bindRequest's namespace lock.
      const outcome = await store.addOutcome(projectId, attemptId, clear);
      if (outcome.state !== "not-seen") throw new Error("The request is recorded. Check its current status.");
    },
    async withJournalLock(change) {
      const lock = await acquireWorkLock(dir, { stateRoot, waitMs: SHARED_SAVE_WAIT_MS });
      try { change(); } finally { await lock.release(); }
    },
  });
  function serial<T>(selector: InboxProject, run: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([root, selector.projectId]);
    const previous = queues.get(key) ?? Promise.resolve();
    const result = previous.then(run);
    const tail = result.then(() => undefined, () => undefined);
    queues.set(key, tail);
    void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return result;
  }
  const result: Required<Omit<InboxActions, "resetIssueChoice">> = {
    enabled: true,
    storageReady: () => actions.storageReady(),
    async add(selector, fields, target) {
      // A second frame must not queue another Add behind a successful submission.
      const key = JSON.stringify([root, selector.projectId]);
      if (adding.has(key)) throw new Error("An Add is already running for this project.");
      adding.add(key);
      try { return await serial(selector, () => actions.add(selector, fields, target)); }
      finally { adding.delete(key); }
    },
    discardAdd: (selector, attemptId) => serial(selector, () => actions.discardAdd!(selector, attemptId)),
    setAsideSend: (selector, batchId) => serial(selector, () => actions.setAsideSend!(selector, batchId)),
    checkAdd: (selector) => serial(selector, () => actions.checkAdd(selector)),
    resume: (selector, requestId) => serial(selector, () => actions.resume(selector, requestId)),
    send: (selector, target, numbers) => serial(selector, () => actions.send(selector, target, numbers)),
    checkSend: (selector) => serial(selector, () => actions.checkSend(selector)),
    acknowledgeSend: (selector, batchId) => serial(selector, () => {
      if (!batchId) throw new Error("The Send outcome is not confirmed yet.");
      return actions.acknowledgeSend(selector, batchId);
    }),
    sweep: (selector, binding) => serial(selector, () => actions.sweep(selector, binding)),
  };
  return result;
}
