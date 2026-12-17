import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export async function syncDirectory(dir: string): Promise<void> {
  let handle;
  try {
    handle = await open(dir, "r");
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally {
    await handle?.close();
  }
}

export async function writeAtomic(file: string, text: string, beforeReplace?: (stagedFile: string) => Promise<void>, durable = false): Promise<void> {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text);
      if (durable) await handle.sync();
    } finally {
      await handle.close();
    }
    if (beforeReplace) await beforeReplace(temp);
    await rename(temp, file);
    if (durable) await syncDirectory(dirname(file));
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** For writers that a synchronous shutdown must not overtake: nothing can run between the caller's check and the rename. */
export function writeAtomicSync(file: string, text: string, durable = false): void {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
      if (durable) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
    if (durable) {
      let directory;
      try {
        directory = openSync(dirname(file), "r");
        fsyncSync(directory);
      } catch (error) {
        if (!["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      } finally {
        if (directory !== undefined) closeSync(directory);
      }
    }
  } catch (error) {
    try { unlinkSync(temp); } catch { /* Preserve the original write or rename failure. */ }
    throw error;
  }
}
