import { acquireWorkLock } from "../src/worker/work-lock";

/** Another save that holds the state lock well past the short default wait (80 ms), then ends. */
export async function holdWorkLock(dir: string, stateRoot?: string): Promise<{ released: Promise<void> }> {
  const lock = await acquireWorkLock(dir, { stateRoot });
  return { released: new Promise((resolve, reject) => { setTimeout(() => lock.release().then(resolve, reject), 300); }) };
}
