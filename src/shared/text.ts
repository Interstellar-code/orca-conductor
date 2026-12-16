/** Cutting and cleaning free text without leaving half an emoji (a lone UTF-16 surrogate) behind. */

/** The first `max` characters of the text, one fewer when the cut would fall inside a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const next = text.charCodeAt(max);
  const splits = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return text.slice(0, splits ? max - 1 : max);
}

/** `JSON.stringify` with every lone surrogate replaced by U+FFFD: strict readers such as jq reject the whole document over one. */
export function stringifyStrict(value: unknown, space?: number): string {
  return JSON.stringify(value, (_key, entry: unknown) => (typeof entry === "string" ? entry.replace(/\p{Surrogate}/gu, "\ufffd") : entry), space);
}
