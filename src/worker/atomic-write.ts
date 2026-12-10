import { open, rename, unlink } from "node:fs/promises";

export async function writeAtomic(file: string, text: string, beforeReplace?: (stagedFile: string) => Promise<void>): Promise<void> {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text);
    } finally {
      await handle.close();
    }
    if (beforeReplace) await beforeReplace(temp);
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
