import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { commandOutcome, commandTimedOut, parseMarker, wrapLine } from "../src/shared/command-block";

const token = "job-42";

it.each([
  { line: "printf '%s' \"one\" # capture is outside this comment\nprintf '%s' \"two\"", output: "onetwo", code: 0 },
  { line: "if true; then printf '%s' 'compound'; fi\n( false || true )", output: "compound", code: 0 },
  { line: "printf '%s' 'before exit'\nexit 17\nprintf 'not reached'", output: "before exit", code: 17 },
])("executes the original shell input ($code)", ({ line, output, code }) => {
  const actual = execFileSync("sh", ["-c", wrapLine(line, token)], { encoding: "utf8" });
  expect(actual).toBe(`${output}\n[conductor:cmd:${token}] exit ${code}\n`);
  expect(parseMarker(actual, token)).toBe(code);
});

it("waits for the complete matching marker across output chunks", () => {
  expect(parseMarker("[conductor:cmd:other] exit 6\n[conductor:cmd:job-42] exit 1", token)).toBeNull();
  expect(parseMarker(["echo [conductor:cmd:job-42] exit 0\n[conductor:cmd:other] exit 16\n[conductor:cmd:jo", "b-42] exit 17\r", "\n"], token)).toBe(17);
  expect(parseMarker("[conductor:cmd:job-42] exit 999\n", token)).toBeNull();
});

it.each([
  ["check", "stop", 0, false, "pass", "yes"],
  ["check", "warn", 1, false, "fail", "no"],
  ["check", "stop", null, true, "unclear", "fallback"],
  ["run", "warn", 0, false, "pass", "next"],
  ["run", "stop", 1, false, "fail", "stop"],
  ["run", "warn", 1, false, "fail", "warn"],
  ["run", "stop", null, true, "unclear", "stop"],
  ["run", "warn", 0, true, "unclear", "warn"],
] as const)("%s/%s exit %s (timed out %s) gives %s and %s", (mode, onFail, exitCode, timedOut, result, next) => {
  expect(commandOutcome(mode, onFail, { exitCode, timedOut, durationMs: 42 })).toEqual({ result, next });
});

it("uses an inclusive time limit", () => {
  expect(commandTimedOut(119_999, 2)).toBe(false);
  expect(commandTimedOut(120_000, 2)).toBe(true);
});
