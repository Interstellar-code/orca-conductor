import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dataDir, legacyDataDirs, rootKey, versionsFolder } from "../src/shared/paths";
import { adoptLegacyState } from "../src/worker/adopt-state";

const hash = (digit: string) => digit.repeat(64);
const put = (file: string, value: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
};
const index = (leads: Record<string, unknown>, members: Record<string, unknown> = {}) => JSON.stringify({ leads, members, launches: {}, planners: {} });
const readIndex = (dir: string) => JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the fork's install folder", () => {
  it("shares one state folder across versions for any publisher's conductor, not for other plugins", () => {
    for (const publisher of ["duegin", "interstellar-code"]) {
      const parent = `/Users/me/Library/Application Support/orca/plugins/${publisher}.conductor`;
      expect(versionsFolder(`${parent}/${hash("a")}`, "darwin")).toBe(parent);
      expect(dataDir(`${parent}/${hash("a")}`, "darwin", "/h")).toBe(dataDir(`${parent}/${hash("b")}`, "darwin", "/h"));
    }
    for (const plugin of ["conductor", "interstellar-code.ensemble", ".conductor"]) {
      expect(versionsFolder(`/Users/me/orca/plugins/${plugin}/${hash("a")}`, "darwin")).toBeNull();
    }
    const win = "C:\\Users\\Me\\AppData\\Roaming\\orca\\plugins\\Interstellar-Code.Conductor";
    expect(versionsFolder(`${win}\\${hash("c")}`, "win32")).toBe(win);
  });
});

describe("adopting the per-version state folders", () => {
  function setup() {
    const base = mkdtempSync(join(tmpdir(), "cu-adopt-"));
    dirs.push(base);
    const home = join(base, "home");
    const parent = join(base, "plugins", "interstellar-code.conductor");
    const older = join(parent, hash("a"));
    const newer = join(parent, hash("b"));
    for (const root of [older, newer]) mkdirSync(root, { recursive: true });
    const legacy = (root: string) => join(home, ".orca-conductor", rootKey(root));
    const shared = dataDir(newer, process.platform, home);
    return { base, home, newer, olderDir: legacy(older), newerDir: legacy(newer), shared, adopt: (log: string[] = []) => adoptLegacyState(shared, legacyDataDirs(newer, process.platform, home), (line) => log.push(line)) };
  }

  it("copies every legacy folder into the shared one, merges their indexes with the newest entry winning, and keeps the old folders", () => {
    const { olderDir, newerDir, shared, adopt } = setup();
    put(join(olderDir, "index.json"), index({ L1: "old one", L2: "old two" }, { M1: "member" }));
    put(join(olderDir, "runs", "R1.json"), "run 1");
    put(join(olderDir, "runs", "R2.json"), "old run 2");
    put(join(newerDir, "index.json"), index({ L2: "new two", L3: "new three" }));
    put(join(newerDir, "runs", "R2.json"), "new run 2");
    utimesSync(join(olderDir, "index.json"), new Date(1000), new Date(1000));
    const log: string[] = [];
    expect(adopt(log)).toEqual([newerDir, olderDir]);
    expect(readIndex(shared).leads).toEqual({ L1: "old one", L2: "new two", L3: "new three" });
    expect(readIndex(shared).members).toEqual({ M1: "member" });
    expect(readFileSync(join(shared, "runs", "R1.json"), "utf8")).toBe("run 1");
    expect(readFileSync(join(shared, "runs", "R2.json"), "utf8")).toBe("new run 2");
    expect(existsSync(join(olderDir, "runs", "R1.json"))).toBe(true);
    expect(existsSync(`${shared}.adopting`)).toBe(false);
    if (process.platform !== "win32") expect(statSync(shared).mode & 0o077).toBe(0);
    expect(log.join("; ")).toContain("adopted");
  });

  it("copies no lock or temporary file a worker left, and refuses a legacy folder holding a link", () => {
    const { home, olderDir, newerDir, shared, adopt } = setup();
    put(join(newerDir, "runs", "R1.json"), "run 1");
    put(join(newerDir, "runs", "R2.json.tmp"), "half");
    put(join(newerDir, "work.lock", "owner.json"), "{}");
    put(join(olderDir, "runs", "R5.json"), "run 5");
    const outside = join(dirname(home), "secret.json");
    put(outside, "secret");
    symlinkSync(outside, join(olderDir, "runs", "R9.json"));
    const log: string[] = [];
    expect(adopt(log)).toEqual([newerDir]);
    expect(existsSync(join(shared, "runs", "R1.json"))).toBe(true);
    expect(existsSync(join(shared, "runs", "R2.json.tmp"))).toBe(false);
    expect(existsSync(join(shared, "work.lock"))).toBe(false);
    expect(existsSync(join(shared, "runs", "R5.json"))).toBe(false);
    expect(existsSync(join(shared, "runs", "R9.json"))).toBe(false);
    expect(log.join("; ")).toContain("could not adopt");
  });

  it("clears a staging folder a dead start left and adopts again", () => {
    const { newerDir, shared, adopt } = setup();
    put(join(newerDir, "runs", "R1.json"), "run 1");
    put(join(`${shared}.adopting`, "runs", "R0.json"), "half a copy");
    expect(adopt()).toEqual([newerDir]);
    expect(existsSync(join(shared, "runs", "R1.json"))).toBe(true);
    expect(existsSync(join(shared, "runs", "R0.json"))).toBe(false);
    expect(existsSync(`${shared}.adopting`)).toBe(false);
  });

  it("fills a shared folder that exists without state, and leaves one that holds state alone", () => {
    const { newerDir, shared, adopt } = setup();
    put(join(newerDir, "index.json"), index({ L1: "one" }));
    put(join(newerDir, "runs", "R1.json"), "run 1");
    put(join(shared, "items", "keep.json"), "work item");
    expect(adopt()).toEqual([newerDir]);
    expect(readFileSync(join(shared, "items", "keep.json"), "utf8")).toBe("work item");
    expect(readIndex(shared).leads).toEqual({ L1: "one" });
    put(join(newerDir, "runs", "R3.json"), "run 3");
    expect(adopt()).toEqual([]);
    expect(existsSync(join(shared, "runs", "R3.json"))).toBe(false);
  });

  it("writes nothing through a shared folder that is a link", () => {
    const { base, newerDir, shared, adopt } = setup();
    put(join(newerDir, "runs", "R1.json"), "run 1");
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(dirname(shared), { recursive: true });
    symlinkSync(elsewhere, shared);
    const log: string[] = [];
    expect(adopt(log)).toEqual([]);
    expect(existsSync(join(elsewhere, "runs"))).toBe(false);
    expect(log.join("; ")).toContain("not adopting");
  });

  it("finds nothing to adopt for a folder that is not an installed version", () => {
    const { home } = setup();
    expect(legacyDataDirs(join(home, "checkout"), process.platform, home)).toEqual([]);
  });
});
