# Sample screens (`samples/<agent>/*.txt`)

Owner-written captures of a real usage-limit screen, one file per capture. A
matcher reads only this folder and `phrases.json`; nothing else, no network.

## How to capture (Requirement 3)

Do **not** burn credits on purpose to force a limit. Save a sample the next
time a real limit appears while you are using the CLI, or take it from a public
issue or doc quoted in `M5S2-LimitsSpike.findings.md` by reference — never
pasted whole into this repo.

## Header line (first line, one line)

Every `.txt` file starts with one header line in this exact shape:

```
agent: <claude|codex|gemini|opencode|omp> | cli: <version> | date: <YYYY-MM-DD> | capture: <how captured> | kind: <limit|normal>
```

- `agent` — which CLI it came from (the folder name must match).
- `cli` — the CLI version that printed it.
- `date` — the date it was captured (`YYYY-MM-DD`).
- `capture` — how: `live-limit`, `public-issue <url>` or `doc <url>`.
- `kind` — `limit` for a limit screen or `normal` for an ordinary screen.

`match-check.mjs` reads the header, then matches each phrase against the whole
screen joined with newlines (case-insensitive), excluding the header. Mark a
screen *without* a limit as `kind: normal` to check for false positives. The
report identifies matching phrase IDs and prints the first reset text found at
or after a matching phrase; it prints `no match` when none match.

For entries in `phrases.json`, use `reset: "clock-time"`, `"duration"`,
`"date"`, or `"none"`, and record the date the source was read as
`sourceDate: "YYYY-MM-DD"`. Each entry has `id`, `text`, `pattern` (regex
source), `reset`, `cliVersions` (array), `verified` (boolean), `ref` (URL or
sample path), `sourceDate`, and `sample` (documented text for an unverified
entry). Do not invent phrases; a phrase without a captured sample stays
`verified: false`. Reset extraction recognizes numeric clock times, ISO dates,
month-name dates (including ordinal days), and durations in seconds through
days. Durations can use words or compact `d`, `h`, `m`, `s` units, joined or
spaced (for example `2h30m` or `2h 30m`). A weekday or date before a clock
time is kept with it. The matcher
keeps `UTC` and `GMT` with optional signed offsets (for example `GMT+5:30`),
common uppercase abbreviations such as `EST` and `PST`, and parenthesized
region zones such as `(America/New_York)`. It does not treat an arbitrary
word as a zone or convert the extracted text to an absolute time.

## Scrub rule (K3)

Before saving, remove every account name, email and token. The matcher refuses
any sample whose text matches an email pattern (`local@domain.tld`) and does
not print the offending text. Scrub first; do not rely on the matcher to catch it.
