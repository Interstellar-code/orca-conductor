import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { excerpt } from "../src/shared/collab";
import { startSummary } from "../src/shared/team";
import { cutText, stringifyStrict } from "../src/shared/text";

const LONE = /\p{Surrogate}/u;

describe("cutText", () => {
  it("keeps short text and cuts plain text at the limit", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("abcd", 3)).toBe("abc");
    expect(cutText("", 3)).toBe("");
  });

  it("drops an emoji the cut would split and keeps one that fits", () => {
    expect(cutText("ab🤖cd", 3)).toBe("ab");
    expect(cutText("ab🤖cd", 4)).toBe("ab🤖");
    expect(cutText("🤖", 1)).toBe("");
  });

  it("never leaves half an emoji at any length", () => {
    const text = "a🤖🧠b💾".repeat(3);
    for (let max = 0; max <= text.length; max++) {
      const cut = cutText(text, max);
      expect(cut).not.toMatch(LONE);
      expect(text.startsWith(cut)).toBe(true);
      expect(cut.length).toBeGreaterThanOrEqual(max - 1);
    }
  });

  it("is what excerpts and start summaries use", () => {
    expect(excerpt("ab🤖cd", 4)).toBe("ab…");
    expect(startSummary({ kind: "condition", check: "jev", command: undefined, text: `${"x".repeat(47)}🤖 is ready` })).toBe(`if: ${"x".repeat(47)}…`);
  });
});

describe("stringifyStrict", () => {
  it("replaces lone surrogates and leaves everything else as JSON.stringify does", () => {
    const value = { note: "ok 🤖", list: [1, null, undefined, "é"], skip: undefined, at: new Date(0) };
    expect(stringifyStrict(value, 2)).toBe(JSON.stringify(value, null, 2));
    expect(stringifyStrict({ note: "cut \ud83d…", low: "\udd16" })).toBe('{"note":"cut \ufffd…","low":"\ufffd"}');
  });

  it.skipIf(process.platform === "win32")("cleans a note stored before the fix in the CLI's JSON output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cond-text-"));
    const socket = join(dir, "c.sock");
    const cli = join(dir, "cli.cjs");
    buildSync({ entryPoints: ["src/cli/orca-conductor.ts"], outfile: cli, bundle: true, platform: "node", format: "cjs", logLevel: "silent" });
    const server = createServer((peer) => {
      peer.once("data", () => peer.end(`${JSON.stringify({ text: "", data: { sessions: [{ note: "cut \ud83d…" }] } })}\n`));
    });
    try {
      await new Promise<void>((resolve) => server.listen(socket, resolve));
      const { stdout } = await promisify(execFile)(process.execPath, [cli, "--socket", socket, "sessions", "--json"]);
      expect(stdout).not.toContain("\\ud83d");
      expect(JSON.parse(stdout)).toEqual({ ok: true, sessions: [{ note: "cut \ufffd…" }] });
    } finally {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
