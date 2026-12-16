export function claudeModelLabel(model: string): string {
  const named = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)[.-](\d+)(?:-\d{8})?)?$/i.exec(model);
  if (!named) return model;
  const family = named[1]!;
  return `${family[0]!.toUpperCase()}${family.slice(1).toLowerCase()}${named[2] ? ` ${named[2]}.${named[3]}` : ""}`;
}
