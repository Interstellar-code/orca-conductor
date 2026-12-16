export function claudeModelLabel(model: string): string {
  const named = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)[.-](\d+)(?:-\d{8})?)?$/i.exec(model);
  if (!named) return model;
  const family = named[1]!;
  return `${family[0]!.toUpperCase()}${family.slice(1).toLowerCase()}${named[2] ? ` ${named[2]}.${named[3]}` : ""}`;
}

const agentNames: Record<string, string> = {
  claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP",
  copilot: "Copilot", pi: "Pi", amp: "Amp", grok: "Grok", cursor: "Cursor", droid: "Droid", antigravity: "Antigravity",
};

export function modelLabel(key: string): string {
  const colon = key.indexOf(":");
  if (colon < 0) return claudeModelLabel(key);
  const agent = key.slice(0, colon);
  const model = key.slice(colon + 1);
  if (agent === "claude" && model !== "default") return claudeModelLabel(model);
  return `${Object.hasOwn(agentNames, agent) ? agentNames[agent] : agent} · ${model === "default" ? "default model" : model}`;
}
