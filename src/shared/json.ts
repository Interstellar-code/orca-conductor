// Orca checks every value that crosses to the host as JSON: a panel's request input, a worker's answer, stored data.
// An `undefined` inside an object fails that check with "Invalid input". Editor drafts and zod output keep unset optional
// fields (such as a candidate's model) as `undefined` keys, so values are made plain JSON before they cross.
export function toJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * What is wrong with command input that looks like JSON but doesn't parse: the parser's words, where (line and column),
 * the line with a caret under the spot, and what usually causes it. Agents pass JSON through a shell, which can end a
 * quoted argument early or collapse a backslash.
 */
export function jsonInputProblem(text: string, error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
  const at = /at position (\d+)/.exec(message);
  const lines = [`The input is not valid JSON: ${message}`];
  if (at) {
    const position = Math.min(Number(at[1]), text.length);
    const before = text.slice(0, position);
    const line = before.split("\n").length;
    const column = position - before.lastIndexOf("\n");
    if (!/line \d+ column \d+/.test(message)) lines[0] += ` (line ${line} column ${column})`;
    const source = text.split("\n")[line - 1] ?? "";
    const start = Math.max(0, column - 41);
    lines.push(`  ${source.slice(start, start + 80)}`, `  ${" ".repeat(column - 1 - start)}^`);
  }
  lines[0] += ".";
  lines.push("Check how your shell passed it: inside '…' a single quote ends the argument, and a backslash in a JSON string is written twice (\\\\). Long input is safest on stdin, in a quoted heredoc: <command> - <<'JSON' … JSON.");
  return lines.join("\n");
}
