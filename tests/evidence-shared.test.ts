import { expect, test, vi } from "vitest";
import { checkEvidenceFile, EVIDENCE_EVENTS, IMAGE_MAX_BYTES, parseEvidenceArgs, RECORDING_MAX_BYTES, RECORDING_MAX_SECONDS } from "../src/shared/evidence";

const png = Buffer.from("89504e470d0a1a0a", "hex");
const webm = Buffer.from("1a45dfa39f4282847765626d", "hex");

test.each([
  ["test.PNG", png, "png"], ["a.jpeg", Buffer.from("ffd8ffe0", "hex"), "jpg"],
  ["a.jpg", Buffer.from("ffd8ffdb", "hex"), "jpg"],
] as const)("accepts matching %s up to the image limit", (name, head, ext) => {
  expect(checkEvidenceFile(head, IMAGE_MAX_BYTES, name)).toEqual({ kind: "image", ext });
  expect(() => checkEvidenceFile(head, IMAGE_MAX_BYTES + 1, name)).toThrow(/10 MB/);
});

test("checks the WebP RIFF length against the actual byte count", () => {
  const head = Buffer.from("524946461e000000574542505650384c11000000", "hex");
  expect(checkEvidenceFile(head, 38, "a.webp")).toEqual({ kind: "image", ext: "webp" });
  expect(() => checkEvidenceFile(head, 37, "a.webp")).toThrow(/Unknown/);
});

test("refuses empty, key, text, unknown and mismatched files distinctly", () => {
  expect(() => checkEvidenceFile(png, 0, "a.png")).toThrow(/empty/);
  expect(() => checkEvidenceFile(Buffer.from("-----BEGIN PRIVATE KEY-----"), 50, "a.png")).toThrow(/Keys/);
  expect(() => checkEvidenceFile(Buffer.from("not a screenshot"), 16, "a.png")).toThrow(/Text/);
  expect(() => checkEvidenceFile(Buffer.from([0, 1, 2]), 3, "a.jpg")).toThrow(/Unknown/);
  expect(() => checkEvidenceFile(png, png.length, "a.jpg")).toThrow(/extension/);
  expect(() => checkEvidenceFile(Buffer.from("....ftypheic"), 12, "a.mp4")).toThrow(/Text/);
  expect(() => checkEvidenceFile(Buffer.from("AAAAftypisomsecret"), 18, "a.mp4")).toThrow(/Text/);
  expect(() => checkEvidenceFile(Buffer.from("RIFF....WEBPVP8L"), 16, "a.webp")).toThrow(/Text/);
  expect(() => checkEvidenceFile(Buffer.from("\0\0\0\x18ftypisom"), 16, "a.mp4")).toThrow(/Unknown/);
});

test.each([
  ["webm", webm], ["mp4", Buffer.from("\0\0\0\x18ftypisom")], ["mov", Buffer.from("\0\0\0\x18ftypqt  ")],
] as const)("checks %s separately from screenshots", (ext, head) => {
  expect(checkEvidenceFile(head, RECORDING_MAX_BYTES, `clip.${ext}`)).toEqual({ kind: "recording", ext });
  expect(() => checkEvidenceFile(head, RECORDING_MAX_BYTES + 1, `clip.${ext}`)).toThrow(/50 MB/);
});

test("refuses recording when S3 support is disabled", async () => {
  vi.resetModules();
  vi.doMock("../src/shared/uitest", () => ({ RECORDING_AVAILABLE: false }));
  try {
    // Reload after installing the unavailable-platform module; static imports already saw the Mac flag.
    const disabled = await import("../src/shared/evidence");
    expect(() => disabled.checkEvidenceFile(webm, webm.length, "clip.webm")).toThrow(/unavailable/);
  } finally {
    vi.doUnmock("../src/shared/uitest");
    vi.resetModules();
  }
});

const add = ["add", "shot.png", "--attempt", "bound", "--label", " login page "];
test("preserves labels and original bindings through flags and direct JSON", () => {
  const expected = { action: "add", file: "/tree/shot.png", attempt: "bound", label: " login page ", step: 999, failed: true };
  expect(parseEvidenceArgs([...add, "--step", "999", "--failed"], "/tree")).toEqual(expected);
  expect(parseEvidenceArgs([JSON.stringify(expected)], "/other")).toEqual(expected);
  expect(parseEvidenceArgs(["status"], "/tree")).toEqual({ action: "status" });
  expect(parseEvidenceArgs(["add", "clip.webm", ...add.slice(2), "--seconds", "10.766"], "/tree")).toMatchObject({ seconds: 10.766 });
});

test("rejects malformed or ambiguous evidence before transport", () => {
  for (const argv of [[], ["status", "--failed"], ["pass"], add.slice(0, 4), add.slice(0, 5),
    ["add", "a.png", "--label", "one"], [...add, "--step"], [...add, "--step", "--failed"], [...add, "--extra"],
    [...add, "--attempt", "other"], [...add, "--failed", "--failed"], ["{bad"], ['{"action":"pass"}'],
    ...["", "a\nb", "x".repeat(121)].map(label => [...add.slice(0, 5), label]),
    ...["0", "1.1", "1000", "foo"].map(step => [...add, "--step", step]),
    ...["NaN", "Infinity", "0", "-1", String(RECORDING_MAX_SECONDS + 1)].map(n => [...add, "--seconds", n]),
  ]) expect(() => parseEvidenceArgs(argv, "/tree"), JSON.stringify(argv)).toThrow(/Usage: agent-team evidence/);
});

test("groups the nine evidence actions by factory kind, independent of actor", () => {
  expect(EVIDENCE_EVENTS).toEqual({
    team: ["evidence-added"],
    conductor: ["app-started", "app-stopped", "app-failed", "ui-check-waiting", "ui-check-auto-passed", "evidence-deleted"],
    you: ["ui-check-passed", "ui-check-sent-back"],
  });
});
