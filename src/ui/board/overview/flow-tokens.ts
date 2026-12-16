export const flowColors = {
  github: "#9aa3ad",
  manual: "#fb923c",
  conductor: "#6d8cff",
  working: "#8da4ff",
  limited: "var(--c-limit-ink)",
  automation: "#22d3ee",
  gate: "#f5a524",
  escalated: "#e5484d",
  shipped: "#30a46c",
  development: "#60a5fa",
  support: "#f472b6",
  docs: "#34d399",
  shared: "#9aa3ad",
  canvas: "var(--bg)",
  border: "var(--border)",
  card: "var(--card)",
} as const;

export function mixOn(colour: string, percent: number, base: string): string {
  return `color-mix(in srgb, ${colour} ${percent}%, ${base})`;
}
