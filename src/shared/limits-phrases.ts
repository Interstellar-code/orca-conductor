import type { LimitMatcher } from "./limits.js";

export const BUILTIN_LIMIT_MATCHERS: readonly LimitMatcher[] = [
  // S2 P1 — Claude Code
  {
    id: "claude-session-limit", agent: "claude", source: "builtin", scope: "account",
    text: "You've hit your session limit", match: { pattern: "You've hit your session limit" }, reset: "clock",
    cliVersions: "unversioned documentation", verified: false,
    ref: "https://code.claude.com/docs/en/errors.md#youve-hit-your-session-limit",
    sample: "You've hit your session limit",
  },
  {
    id: "claude-weekly-limit", agent: "claude", source: "builtin", scope: "account",
    text: "You've hit your weekly limit", match: { pattern: "You've hit your weekly limit" }, reset: "clock",
    cliVersions: "unversioned documentation", verified: false,
    ref: "https://code.claude.com/docs/en/errors.md#youve-hit-your-session-limit",
    sample: "You've hit your weekly limit",
  },
  {
    id: "claude-opus-limit", agent: "claude", source: "builtin", scope: "model",
    text: "You've hit your Opus limit", match: { pattern: "You've hit your Opus limit" }, reset: "clock",
    cliVersions: "unversioned documentation", verified: false,
    ref: "https://code.claude.com/docs/en/errors.md#youve-hit-your-session-limit",
    sample: "You've hit your Opus limit",
  },
  {
    id: "claude-sonnet-limit", agent: "claude", source: "builtin", scope: "model",
    text: "You've hit your Sonnet limit", match: { pattern: "You've hit your Sonnet limit" }, reset: "clock",
    cliVersions: "unversioned documentation", verified: false,
    ref: "https://code.claude.com/docs/en/errors.md#youve-hit-your-session-limit",
    sample: "You've hit your Sonnet limit",
  },
  // S2 P2 — Codex
  {
    id: "codex-usage-limit", agent: "codex", source: "builtin", scope: "account",
    text: "You’ve hit your usage limit", match: { pattern: "You[’']ve hit your usage limit" }, reset: "clock",
    cliVersions: "source revision 58c431d48970", verified: false,
    ref: "https://github.com/openai/codex/blob/58c431d48970ad6c3cbfba8098be01933634bbf7/codex-rs/protocol/src/error.rs",
    sample: "You’ve hit your usage limit",
  },
  // S2 P3 — Gemini CLI
  {
    id: "gemini-usage-limit", agent: "gemini", source: "builtin", scope: "model",
    text: "Usage limit reached for", match: { pattern: "Usage limit reached for" }, reset: "clock",
    cliVersions: "source revision 35d7eb307023", verified: false,
    ref: "https://github.com/google-gemini/gemini-cli/blob/35d7eb307023e641a2b744feb4f4f1d6f6ec91ea/packages/cli/src/ui/hooks/useQuotaAndFallback.ts",
    sample: "Usage limit reached for",
  },
  // S2 P4 — OpenCode
  {
    id: "opencode-free-limit", agent: "opencode", source: "builtin", scope: "model",
    text: "Free usage limit reached.", match: { pattern: "Free usage limit reached\\." }, reset: "none",
    cliVersions: "source revision 55249ec4a438", verified: false,
    ref: "https://github.com/anomalyco/opencode/blob/55249ec4a438/packages/core/src/session/to-session-error.ts",
    sample: "Free usage limit reached.",
  },
  {
    id: "opencode-workspace-limit", agent: "opencode", source: "builtin", scope: "model",
    text: "Workspace usage limit reached.", match: { pattern: "Workspace usage limit reached\\." }, reset: "none",
    cliVersions: "source revision 55249ec4a438", verified: false,
    ref: "https://github.com/anomalyco/opencode/blob/55249ec4a438/packages/core/src/session/to-session-error.ts",
    sample: "Workspace usage limit reached.",
  },
  // S2 P5 — OMP; the bare subject also appears on retry rows.
  {
    id: "omp-account-limit-reset", agent: "omp", source: "builtin", scope: "account",
    text: "Account usage limit reached; resets in", match: { pattern: "\\baccount usage limit reached; resets in\\s+\\d" }, reset: "relative",
    cliVersions: "source revision b9a42ecc92b3", verified: false,
    ref: "https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/controllers/event-controller.ts#L339-L348",
    sample: "Anthropic account usage limit reached; resets in 2h30m",
  },
];
