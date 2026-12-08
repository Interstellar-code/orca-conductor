// Serving the `agent-team` socket. On Windows it is a named pipe, which can't be removed like a stale Unix socket: while
// a worker Orca is replacing still holds it, a new worker's listen fails with EADDRINUSE, so it keeps trying.
import { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { connect, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, sep } from "node:path";

/**
 * Makes the folder of a Unix socket this user's alone (0700) before the socket is served there: ~/.orca-conductor, or the
 * folder in /tmp used when that path is too long, which must then be a real folder of this user's, not a link and not one
 * someone else made first. Returns what is wrong, or null. Windows pipes have no folder.
 */
export function privateSocketFolder(path: string, uid: number | undefined = process.getuid?.(), home: string = homedir()): string | null {
  if (path.startsWith("\\\\")) return null;
  const dir = dirname(path);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // In the home folder a link is the user's own doing; elsewhere it may be anyone's.
    const stat = dir.startsWith(home + sep) ? statSync(dir) : lstatSync(dir);
    if (!stat.isDirectory()) return `${dir} is not a folder`;
    if (uid !== undefined && stat.uid !== uid) return `${dir} belongs to another user`;
    if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
    return null;
  } catch (error) {
    return String(error);
  }
}

/** Waits for the primary endpoint with the original busy-address retry policy. */
export function listenRetrying(server: Server, path: string, log: (message: string) => void, attempts = 20, delayMs = 500, onFailure?: (error: Error) => void): () => void {
  return listenWhenFree(server, path, log, attempts, delayMs, { primary: true, onFailure });
}

/**
 * Takes an endpoint only after its worker has let it go. On Unix an owned socket file nobody answers on is stale;
 * a Windows pipe is free when its holder is gone. Retries slow down tenfold after `attempts`. The returned function
 * cancels a pending bind or closes a listening server.
 */
export function listenWhenFree(server: Server, path: string, log: (message: string) => void, attempts = 60, delayMs = 1000, options?: { primary: boolean; onFailure?: (error: Error) => void }): () => void {
  let tries = 0;
  let timer: NodeJS.Timeout | undefined;
  let probe: Socket | undefined;
  let closed = false;
  const stopTrying = () => {
    closed = true;
    clearTimeout(timer);
    probe?.destroy();
  };
  server.once("close", stopTrying);
  const fail = (error: Error) => {
    log(`agent-team socket ${path}: ${String(error)}`);
    options?.onFailure?.(error);
  };
  const later = () => {
    if (closed) return;
    tries += 1;
    if (options?.primary && tries === attempts) log(`agent-team socket: ${path} is still in use by another process; still trying`);
    timer = setTimeout(attempt, tries >= attempts ? delayMs * 10 : delayMs);
    if (!options?.primary) timer.unref();
  };
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE" && !server.listening) later();
    else if (!closed) fail(error);
  });
  const attempt = () => {
    if (closed) return;
    if (path.startsWith("\\\\")) return void server.listen(path);
    let stat;
    try {
      stat = lstatSync(path, { throwIfNoEntry: false });
    } catch (error) {
      return fail(error as Error);
    }
    if (!stat) return void server.listen(path);
    if (!stat.isSocket()) return fail(new Error("not a socket; not serving it"));
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) return fail(new Error("belongs to another user; not serving it"));
    const stale = stat;
    const pending = probe = connect(path);
    pending.once("connect", () => {
      pending.destroy();
      probe = undefined;
      later();
    });
    pending.once("error", (error: NodeJS.ErrnoException) => {
      pending.destroy();
      probe = undefined;
      if (closed) return;
      if (error.code !== "ECONNREFUSED" && error.code !== "ENOENT") return fail(error);
      if (error.code === "ECONNREFUSED") {
        try {
          const current = lstatSync(path, { throwIfNoEntry: false });
          if (current?.isSocket() && current.uid === stale.uid && current.dev === stale.dev && current.ino === stale.ino) unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") return fail(error as Error);
        }
      }
      server.listen(path);
    });
  };
  attempt();
  return () => {
    stopTrying();
    server.close();
  };
}
