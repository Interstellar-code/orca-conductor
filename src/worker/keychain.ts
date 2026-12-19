export type KeychainError = "bad-key" | "not-found" | "denied" | "unavailable";
type KeychainResult<T = undefined> = { ok: true; value: T } | { ok: false; reason: KeychainError };
export interface KeychainCommand {
  args: string[];
  stdin?: string;
  lockFd?: number;
  capture?: boolean;
}
export type KeychainRunner = (command: KeychainCommand) => Promise<{ code: number | null; stdout: string; stderr: string }>;
export interface KeyStore {
  get(): Promise<KeychainResult<string>>;
  has(): Promise<KeychainResult>;
  set(key: string, lockFd: number): Promise<KeychainResult>;
  remove(lockFd: number): Promise<KeychainResult>;
}
export const validJevKey = (value: string): boolean => /^[A-Za-z0-9._~+/=-]{16,512}$/.test(value);
const ok = { ok: true, value: undefined } as const;
const failure = (reason: KeychainError) => ({ ok: false, reason } as const);

export function createKeychain({ run, service = "orca-conductor.jev", account = "default", platform = process.platform }:
  { run: KeychainRunner; service?: string; account?: string; platform?: string }): KeyStore {
  const item = ["-s", service, "-a", account];
  async function invoke(cmd: KeychainCommand): Promise<KeychainResult<string>> {
    if (platform !== "darwin") return failure("unavailable");
    try {
      const { code, stdout, stderr } = await run(cmd);
      if (code === 0 && !cmd.stdin) return { ok: true, value: stdout };
      if (code === 0 && !stderr.trim()) return { ok: true, value: "" };
      if (code !== 0 && /^security: SecKeychain(?:SearchCopyNext|ItemDelete): The specified item could not be found in the keychain\.\s*$/.test(stderr)) return failure("not-found");
      if (/^(?:security: )?(?:Sec\w+: )?(?:User interaction is not allowed\.|User canceled the operation\.|Authorization was denied\.)\s*$/.test(stderr)) return failure("denied");
    } catch { return failure("unavailable"); }
    return failure("unavailable");
  }
  return {
    async get() {
      const result = await invoke({ args: ["find-generic-password", ...item, "-w"], capture: true });
      if (!result.ok) return result;
      const value = result.value.trim();
      return validJevKey(value) ? { ok: true, value } : failure("unavailable");
    },
    async has() {
      const result = await invoke({ args: ["find-generic-password", ...item] });
      return result.ok ? ok : result;
    },
    async set(key, lockFd) {
      const value = key.trim();
      if (!validJevKey(value)) return failure("bad-key");
      // Security's interactive interpreter handles the command; conservative names need no quoting.
      if (!item.every(arg => /^[\w.-]+$/.test(arg))) return failure("unavailable");
      const result = await invoke({ args: ["-i"], stdin: `add-generic-password -U ${item.join(" ")} -w ${value}\n`, lockFd, capture: true });
      return result.ok ? ok : result;
    },
    async remove(lockFd) {
      const result = await invoke({ args: ["delete-generic-password", ...item], lockFd });
      return result.ok ? ok : result;
    },
  };
}
