# Strip Chinese language support

Status: accepted by Rohit on 2026-12-07 after 5 review rounds (accepted at cap). Refreshed on 2026-12-08 for main after PR #9 (upstream fixes): line numbers in `src/worker/collab.ts`, `src/worker/api.ts` and `src/worker/adapter.ts` updated, the new effort-note Chinese text and `tests/confirm-chat.test.ts` (T11) added, inventory overlap with F009 settled. Ready to execute. No code changed yet.

## Goal

Remove the Simplified Chinese capability from the Ensemble plugin in this fork. Afterwards the plugin gives agents English instructions only, its UI is English only, and nothing selects or stores a language. English stays the only language.

## Decisions (Rohit, 2026-12-07)

1. Old team files with `"language": "zh"`: no legacy handling. The fork has no users or projects yet, so the `language` field is removed from the team schema. `TeamSchema` (`src/shared/team.ts`) is not strict, so an old file still parses and the key is dropped. The team editor's `toDraft` (`src/ui/team/draft.ts`) copies unknown keys, so an old key survives an editor save; that is accepted.
2. CLI `--language` flag: removed, and passing it fails with a clear error (design in step 5).
3. Chinese screenshots and the README 中文 section: deleted.
4. UI strings: `src/ui/strings.ts` keeps the shape `STRINGS = { en: {...} }` with the `zh` tree deleted; `src/ui/i18n.ts` keeps `t()` and `type Tree = typeof STRINGS.en`, and looks up `STRINGS.en` only (no `isZh`).
5. Full strip: all Chinese code is deleted. Rohit accepts the extra upstream rebase conflicts this causes; when rebasing, resolve conflicts in the zh parts of upstream files by dropping the Chinese side and keeping upstream's English changes.

## Design (settled, so the implementer decides nothing)

1. Prompts: delete `src/shared/prompts.ts` (`promptsFor`, `Prompts`) and `src/shared/prompt-zh.ts`. Every caller imports the English set directly: `import * as P from "../shared/prompt"`, and `promptsFor(x).foo(...)` becomes `P.foo(...)`. Delete the local `const P`/`MP`/`prompts = promptsFor(...)` lines (`src/worker/collab.ts:256, 672, 970, 1036, 1655`; `src/worker/hooks.ts:198, 244`; `src/worker/api.ts:282`). No `Prompts` type is kept (it is used only inside `prompts.ts`).
2. Tools: in `src/worker/collab.ts`, `buildTools(lang)` becomes `buildTools()`, `const tr = (en, cn) => ...` is deleted and every `tr("<en>", "<cn>")` becomes the English string. `TOOLSETS` becomes one value `const TOOLS = buildTools()`; `toolsFor(...)` (no callers) is deleted, and `TOOLSETS[lang]` in `handleShim` (`src/worker/collab.ts:2118-2119`) becomes `TOOLS`. Inside `buildTools`, `modeName` is deleted (use `mode` directly), `MODE_HINT` keeps only its English values as a plain constant, and the `state` helper (1189) is deleted, with `member.state` used directly at 1190.
3. Language parameters: drop the `lang`/`language`/`zh` parameter and its zh branch from `inboxText`, `taskLine`, `taskBoardText`, `taskDetail`, `postLine`, `briefText`, `memberName` (`zh` flag), `createRun`; `boardPage`, `runSummary` and `normalizeRun` keep their signatures and only lose their internal language reads (`normalizeRun` stops defaulting `language`); `say(run, en, zh)` (becomes the English string; delete `say`), `WORDS` (keep the shape `WORDS.en` with the `zh` half deleted, so `WORDS[lang]` and `WORDS[run.language ?? "en"]` (838, 954, 969, 978, 995, 1012, 1030, 1045, all in `src/shared/collab.ts`, which PR #9 did not touch) become `WORDS.en`), and `plannerPrompt` (`src/shared/planner.ts`: delete `EXAMPLE_ZH`, the zh branch and the `language` parameter; new signature `plannerPrompt(goal, file, ...rest)` with the remaining parameters in their current order). New shared signatures: `inboxText(posts)`, `taskLine(run, task)`, `taskBoardText(run, readOne?)`, `taskDetail(run, task)`, `postLine(post)`, `briefText(brief)`, `memberName(member)`. Because `taskBoardText(run, "en")` would still typecheck with `"en"` read as `readOne`, every existing call must be checked by hand (see T1 and M6). In `src/worker/collab.ts`, also drop the `lang: PromptLanguage` parameter and update every call site of `headerFor` (176), `dispatch` (245), `launchNoteText` (290), `attachWorker` (302), `closeActive` (459), `withLeadMail` (941), and the `const lang` in `handleShim` (2118). `launchNoteText` now also has an `"effort"` branch (added by PR #9) whose Chinese half goes like the others.
4. Types: delete `PROMPT_LANGUAGES`, `PromptLanguage`, `languageFromLocale`, `isPromptLanguage` from `src/shared/modes.ts`; delete `toLanguage` from `src/worker/api.ts`.
5. Fields removed: `Run.language` (`src/shared/collab.ts`), `LeadSession.language` (`src/worker/store.ts`), `Team.language` (`src/shared/team.ts`), `TeamDraft.language` (`src/ui/team/draft.ts`), `StartInput.language` and the other `language` fields in `src/shared/views.ts`, `AppState.settings.language`, the `language` parameter of `adopt` and `planTeam` in `src/worker/api.ts`. Saved runs and lead sessions under `~/.orca-ensemble/` that still hold `"language"` keep an unread field; no migration.
6. Locale: remove the worker-side locale plumbing: `locale` in `src/ui/orca.ts` request payload and `isZh`, `let locale`, its updates and the inline `zh` constants (91, 147, 152, 164) in `src/worker/main.ts`, `ApiDeps.locale` (`src/worker/api.ts`), `HookDeps.locale` (`src/worker/hooks.ts`), `AppState.locale` (`src/shared/views.ts`). Keep `window.orca.locale` in the `OrcaFrame` type and the date formatting in `src/ui/run/common.tsx:58-59`.
7. Settings: delete the "Agent language" setting from `orca-plugin.json` and `settings.language` everywhere it is read.
8. CLI error: in `src/worker/client.ts`, keep `"language"` in `VALUED` (so the value is not folded into the request text) and, at the top of the `start` case, add `if (flags.language !== undefined) return fail("--language was removed: agents always work in English.");`. Delete the `--language` help line and the `isPromptLanguage` check. Only `start` ever took `--language`, so the check is in `start` only.

## Files

Paths are repo-relative. "Lines" are where the work is today (2026-12-07, upstream v0.5.15; `src/worker/collab.ts`, `src/worker/api.ts` and `src/worker/adapter.ts` refreshed 2026-12-08 for main after PR #9); use them as starting points and find every occurrence with the searches in Verification. "modify" files are upstream files unless marked fork.

### Delete

| # | Path | Note |
| --- | --- | --- |
| D1 | src/shared/prompt-zh.ts | whole file |
| D2 | src/shared/prompts.ts | design 1 |
| D3 | tests/prompt-zh.test.ts | whole file |
| D4 | docs/images/panel-zh.png | |
| D5 | docs/images/run-report-zh.png | |
| D6 | docs/images/run-report-team-zh-light.png | |
| D7 | docs/images/team-editor-zh.png | |

### Modify: shared and worker

| # | Path | What |
| --- | --- | --- |
| M1 | src/shared/modes.ts | design 4 (lines 95-105) |
| M2 | src/shared/team.ts | design 5; header comment line 2 |
| M3 | src/shared/collab.ts | design 3 and 5 (lines 4, 156-157, 220-239, 270, 527-561, 601-808 zh strings, 836-1048) |
| M4 | src/shared/planner.ts | design 3 (lines 2, 15-46) |
| M5 | src/shared/views.ts | design 5 and 6 (lines 3, 14, 38, 70, 110-111, 123) |
| M6 | src/shared/prompt.ts | line 1 comment: drop the prompt-zh reference; line 320 `inboxText(mail, "en")` becomes `inboxText(mail)` |
| M7 | src/shared/json.ts | line 3 comment: drop "the team's language" |
| M8 | src/worker/collab.ts | design 1-3; rewrite the docblock above `buildTools` (1029-1032) to describe the single English tool set; delete `memberLead` and its lookup in `handleShim` (2117-2118), which only served the language (imports 14-16, zh branches 176-689 including the `"effort"` branch of `launchNoteText`, 941-971, buildTools 1033 to about 2054 with about 209 `tr(` calls, TOOLSETS/toolsFor 2056-2061, handleShim 2118-2148, help text 2121-2136). The PR #9 additions with no language in them (`chatConversation`, `chatSnapshot`, the `userConfirmed` chat path, the `chat` field of the brief) stay as they are |
| M9 | src/worker/api.ts | design 1, 4-6 (lines 6-7, 30, 45, 73, 119 view builders; delete the language-only settings reads at 275, 319, 407; 145, 229, 257-262 (including the Chinese half of the `"effort"` text in `noteLaunchAdjustment`, added by PR #9), 272-363 start/adopt/setMode, 405-420 planTeam) |
| M10 | src/worker/hooks.ts | design 1, 5, 6 (lines 6-8, 85-86, 115, 125, 198, 244) |
| M11 | src/worker/main.ts | design 6-7 (lines 33, 54-62, 91-95, 125-127, 147-164: keep the English strings) |
| M12 | src/worker/store.ts | design 5 (lines 10, 38) |
| M13 | src/worker/client.ts | design 8 (lines 7, 29, 72, 306-307, 337) |
| M14 | src/worker/adapter.ts | line 532: delete the Chinese half of the sender-terminal note, keep the English |

### Modify: UI

| # | Path | What |
| --- | --- | --- |
| U1 | src/ui/strings.ts | delete the `zh` tree (from line 626 to the end of the object); delete keys `editor.languageAuto`, `editor.section.language`, `editor.section.languageHint`, `editor.startModal.language`, `report.language`, `report.lang.*`, `app.start.language`, `app.start.languageAuto`; header comment line 1 says English only |
| U2 | src/ui/i18n.ts | decision 4: drop the `isZh` import; `t()` sets `const tree = STRINGS.en` and its lookup becomes `lookup(tree, `${key}_…`) ?? lookup(tree, key) ?? key` (the duplicate `STRINGS.en` fallback is dropped); line 1 comment |
| U3 | src/ui/orca.ts | delete `isZh` (line 44) and `locale` from the request payload (line 35); keep `locale` in the frame type (line 7) |
| U4 | src/ui/panel/start.tsx | delete the language picker state and control and its use in start/adopt (lines 5, 41, 64, 110-111, 132) |
| U5 | src/ui/team/StartModal.tsx | delete the language select and `chosen` language logic (lines 1, 4, 9 `languageOptions`/`LanguageChoice` import, 26, 69-76, 116-117) |
| U6 | src/ui/team/controls.tsx | delete the language control (lines 5, 370-377) |
| U7 | src/ui/team/Editor.tsx | delete the `languageOptions`/`LanguageChoice` import (10), the `"language"` issue mapping (35), the language reference at 487, the language fact chip (557) and the language section (565-571) |
| U8 | src/ui/team/draft.ts | decision 1 (lines 5, 36, 84, 96) |
| U9 | src/ui/team/team.css | delete `.te-lang` rules (lines 97-98) |
| U10 | src/ui/kit.tsx | delete the `languages` icon (line 47); its only uses are in U7 |
| U11 | src/ui/run-report.tsx | delete the Language row (line 165) |
| U12 | src/ui/run/common.tsx | line 140: drop the run-language use; keep lines 58-59 |

### Modify: tests

| # | Path | What |
| --- | --- | --- |
| T1 | tests/task-board.test.ts | delete the zh assertion at 459 and the `memberName(..., true)` case at 324 (expects full-width brackets); drop the `"en"` argument at 451-456 so it does not shift into `readOne` |
| T2 | tests/worker.test.ts | `lead(mode, language)` helper (142-150): drop the parameter and the `language` field; delete the "answers in Chinese for a Chinese team" case (267-271); drop `language` from settings and `locale: () => "en"` at 665 and `language` from fixtures at 405, 780; keep the CJK name cases (72, 247, 711-713) |
| T3 | tests/json.test.ts | drop the comment at 11 and `language: undefined` at 17 (untyped fixture: no check flags it), `language` and `locale` from `createApi` deps (80, 119) and `locale` from the input at 25; keep the CJK name assertions (83-87, 122-130) |
| T4 | tests/client.test.ts | drop `language: "en"` from the `LeadView` fixture (16) and `language` from the settings fixture (47); add a case: `start <path> --language zh fix X` gives `isError` true, `text` equal to the design 8 message, and `started` equal to `[]` |
| T5 | tests/windows.test.ts | drop `language` and `locale` from the fixtures (281, 333) |
| T6 | tests/agents.test.ts | keep: CJK preset and model names test Unicode handling |
| T7 | tests/team.test.ts (new) | with the minimal valid team `{ version: 1, name: "t", goal: "", mode: "team", lead: { agent: "claude" }, roles: [{ name: "api", agent: "claude" }], candidates: [] }` (an empty roster is rejected at src/shared/team.ts:116), add a case using `TeamSchema` from src/shared/team.ts: a team file with `"language": "zh"` parses and the result has no `language` key |
| T9 | tests/launch.test.ts | drop the `"en"` argument from the `plannerPrompt` calls at 113-114 |
| T10 | tests/prompt.test.ts (new) | replaces the coverage lost with D3: copy the English half of the case matrix in `cases()` from tests/prompt-zh.test.ts (its fixtures `makeTeam`, `makeRun`, `withPlan`, the stalled-run case), with an ASCII `userConfirmation` instead of the Chinese one, and with the `language: "zh"` lines of the copied `makeTeam` (20) and `makeRun` (37) removed; check for Han with `/\p{Script=Han}/u`, never a literal CJK range (the old `CJK` constant at 119 contains Han); assert every exported function of `src/shared/prompt.ts` is covered (as lines 125-128 do), each output has no Han characters, each is non-empty except `stalledLine` for an unstalled run, which must be `""`, and `stalledLine` for the stalled run is non-empty |
| T11 | tests/confirm-chat.test.ts (added by PR #9) | make it English: replace every Han string in the file (about 36 lines). `确认` becomes `confirm` everywhere, including the `userConfirmation: "确认"` arguments and `.toBe("确认")` (227) and the mail text in the sent-note case (263); the Chinese conversation text (`做一个待办清单`, `好的`, `简报：……请确认。`, `请先看一下这份很长的计划，`) becomes plain English with the same shape; the long correction at 245 (`不对，确认之前…`) becomes an English correction containing `confirm` and longer than 17 characters, and the long-message case at 104 stays long, so both still fail the 40% share rule of `confirmsBrief` (`src/shared/collab.ts:1093`); the refusal assertion at 236 `toContain("userConfirmation 必须引用用户")` becomes `toContain("userConfirmation must quote the user's reply")` (src/worker/collab.ts:1446). Delete the `language: "zh"` fixture field (193). Keep every case and assertion otherwise: `ownerWords`, `isOrcaMail`, `userMessagesAfter`, the forged-mail and before-snapshot cases. Afterwards `rg "\p{Han}" tests/confirm-chat.test.ts` returns nothing. Confirming in Chinese is not a supported case after this plan |
| T8 | tests/i18n.test.ts (new) | add a case: with no `window.orca`, `t("report.title")` returns `"Run report"` (src/ui/strings.ts:459) |

### Modify: dev harnesses (not covered by typecheck; tsconfig includes only src and tests)

| # | Path | What |
| --- | --- | --- |
| H1 | dev/fake-orca.js | delete the `?lang=` query (lines 1, 6, 35); always `locale: "en-US"` |
| H2 | dev/fake-team-orca.js | delete the `?locale=` query (2, 8), `language` in the sample team (38) and settings (122), `AppState.locale` at 123; set the frame's `locale` at 145 to `"en-US"` |
| H3 | dev/teams-harness.tsx | replace the `?locale=` query at 22 with `locale: "en-US"`; keep the CJK sample name at 13 |
| H4 | dev/make-fixtures.ts | drop `language` (41, 71, 165) |

### Modify: manifest, build, docs

| # | Path | What |
| --- | --- | --- |
| X1 | orca-plugin.json | delete the two zh screenshot objects (28-35, and the trailing comma on 27) and the "Agent language" setting object (111-127, with its separating comma); alt text at 26 drops "agent language" |
| X2 | build.mjs | lines 25-27 comment: UTF-8 output stays (CJK names remain possible in user content), reword without "the Chinese prompts" |
| X3 | README.md | title (3) becomes `# Ensemble for Orca`; delete the language switch (5) and the `## English` heading (11), leaving the `###` sections as they are; line 40 alt text drops "agent language, "; line 47 drops ", the mode and the language" to ", and the mode"; line 49 drops "language, "; delete line 64; line 148 drops the `language` sentence; line 157 "prompts in English and Chinese" becomes "prompts"; delete 161-289 (the `---` separator and `## 中文`) and keep `## License` (290 to end); line 42 becomes "Some screenshots show a generated demo run."; in the English section remove the language feature at 40, 47, 49, 64, 82 (`--language`), 136 (`"language": "en"` in the example), 148, 157 |
| X4 | AGENTS.md (fork, F003) | Code Conventions: drop "Keep agent-facing prompts in prompt.ts and prompt-zh.ts aligned" (keep "agent-facing prompts live in src/shared/prompt.ts"); Key Directories: drop "localized" |
| X5 | docs/designs/project/PanelStart.dc.html (fork, F006) | remove the language picker (43) |
| X6 | docs/designs/project/TeamEditor.dc.html (fork, F006) | remove the language globe/fact chip (36) and the language section (59-60) |
| X7 | docs/designs/project/RunReport.dc.html (fork, F006) | remove the Language row (28) |
| X8 | docs/designs/project/DesignSystem.dc.html (fork, F006) | remove the 中文 sample and the language control (43) |

### Regenerated

| # | Path | What |
| --- | --- | --- |
| G1 | dist/worker.mjs, dist/panel.html, dist/team-editor.html, dist/run-report.html, rebuilt by `npm run build` | only these four may change. dist/agent-team.cjs imports src/shared/json.ts and (since PR #9) src/shared/agents.ts; this plan leaves agents.ts untouched and M7 changes only a comment in json.ts, which the build strips, so it and dist/orca-ensemble.cjs must stay unchanged; if `git diff --name-only dist` shows any other file, stop and report. Never hand-edit (`dist/*.js` is gitignored) |
| G2 | fork-inventory.json | step 10 |

## Steps

Prerequisites: Node 22.12+ (22.x) or Node 24 LTS, and `npm ci` once in the new worktree. The preparatory commit is done: the plan files, the AGENTS.md "Plans and EGM review artifacts" section, the F003 note and the F007 stub are on `main` (0c39cee); step 10 fills F007 out. Then this is one phase on one branch: the session's branch, which Orca creates for the team's new worktree (this plan calls it the session branch). In-progress commits on the session branch are allowed before step 9 (they need not typecheck, since the code does not typecheck between steps 2 and 8); the whole branch is checked at step 9 and merges as one PR. The code does not typecheck between steps 2 and 8; typecheck and tests run at the step-9 checkpoint. Never use `git checkout` or `git stash` to undo.

1. Delete D1 and D2 and their callers' imports (D3 is deleted in step 7, after T10 copies from it).
2. Shared: M1, M2, M3, M4, M5, M6, M7.
3. Worker prompts and tools: M8 (design 1-3).
4. Worker API, hooks, main, store, adapter: M9, M10, M11, M12, M14.
5. CLI: M13.
6. UI: U1-U12.
7. Tests: T1-T11, then delete D3.
8. Dev harnesses, manifest, build comment, docs, canvas: H1-H4, X1-X8, and delete D4-D7.
9. Checkpoint: `npm run typecheck`, `npm test`, `npm run build`, the three harness builds and the searches (Verification 1-6). Fix and repeat until all pass.
10. Fork inventory: add entry F007 (kind `removal`, `upstreamable` false, title "Strip Chinese language support", `added` the commit date, `notes` "English only; Chinese prompts, UI strings, language setting and flag removed. Rebase: drop the Chinese side of conflicts."). Also list, as `added` risk `none`: tests/team.test.ts, tests/i18n.test.ts, tests/prompt.test.ts, and the plan files docs/plans/strip-chinese-language-support.md, .codegraph.json, .review.jsonl, .review-state.json (these four in the earlier plan commit, so add them to F007 then and fill F007 out in step 10). Files: D1-D7 status `deleted` risk `low`; M3, M8, M9, U1 status `modified` risk `high`; M5, M10, M11, M13, U4-U7, T2 status `modified` risk `medium`; every other upstream file in the tables that `git diff --name-status --no-renames $(git merge-base upstream/main HEAD)` reports as changed (the same base the check script uses) gets status `modified` risk `low` (never list a file with no diff, such as T6, which stays unchanged); G1 files status `modified` risk `low` with change "rebuilt". Every `modified` file gets a one-line `change`. A file already listed in another entry stays in that entry only (the check script keys files by path, so a second listing silently replaces the first): `src/worker/collab.ts`, `src/worker/api.ts`, `src/worker/adapter.ts`, `src/worker/store.ts`, `tests/confirm-chat.test.ts` and the G1 files `dist/worker.mjs`, `dist/panel.html` and `dist/team-editor.html` are in F009, so add "; Chinese removed (F007)" to their `change` line there (for `tests/confirm-chat.test.ts`, status `added`, a sentence in F009's `notes`). `dist/agent-team.cjs` is also in F009 but this plan leaves it unchanged (G1), so its F009 line stays as is; `dist/run-report.html` is not in F009 and goes in F007 as before. Raise `api.ts` to risk `high` in F009 (`collab.ts` is already `high`), and name them in F007's `notes`; check `fork-inventory.json` for any other file of the tables that an entry already lists, and do the same. Extend F003 (AGENTS.md) and F006 (design canvas files) by adding a sentence to their `notes` (their files are `added`, so they have no `change` field) instead of listing them in F007. Run `node scripts/fork-inventory-check.mjs`.
11. Commit, run `codegraph cycles` (AGENTS.md) and check any flagged cycle, open a PR from the session branch, run Verification 8 (Rohit or the Mac orchestrator, since it needs a running Orca) and 9 on the PR, and merge it with a merge commit (not squash, so the recorded hashes stay valid, as F005 did); then a follow-up commit fills F007's `commits` (both the preparatory and the main commit) and F003's and F006's, as done for F005 in 81e032c.

## Verification

1. `npm run typecheck` passes.
2. `npm test` passes, including the new cases in T4, T7, T8 and T10 and the rewritten T11.
3. `npm run build` succeeds; then `node dev/build-harness.mjs`, `node dev/build-teams-harness.mjs` and `node dev/make-team-harness.mjs` succeed, and the generated pages open in English.
4. `rg -n -w "zh|isZh|promptsFor|toolsFor|TOOLSETS|PromptLanguage|PROMPT_LANGUAGES|languageFromLocale|isPromptLanguage" src tests dev build.mjs orca-plugin.json` returns only the new cases in `tests/client.test.ts` (T4) and `tests/team.test.ts` (T7).
5. `rg -n "\\p{Han}" src dev orca-plugin.json README.md AGENTS.md build.mjs docs/designs` returns only `dev/teams-harness.tsx` (CJK sample name); `rg -n "\\p{Han}" tests` returns only the Unicode-name cases in `tests/agents.test.ts`, `tests/json.test.ts` and `tests/worker.test.ts`.
6. `rg -n -i "language" src tests dev orca-plugin.json README.md docs/designs` returns only the T4 case in `tests/client.test.ts`, the T7 case in `tests/team.test.ts`, `"language"` in `VALUED` and the design 8 guard in `src/worker/client.ts`, `navigator.language` in `src/ui/run/common.tsx:58`, and comments about the English prompts. `zhipu` (the GLM provider in `src/shared/agent-marks.ts`, `src/shared/brand-icons.ts`, `scripts/brand-icons.py`, `tests/agent-marks.test.ts`) is not language support and stays.
7. `node scripts/fork-inventory-check.mjs` passes.
8. Live check in Orca with the plugin loaded (`orca plugin dev load .`): the panel, the team editor and the run report show English and no language control; with the dev plugin loaded, find the dev worker's socket (`socketPath(<checkout root>)` in src/shared/paths.ts; it must be the dev checkout's, not an installed plugin's), unset `ORCA_ENSEMBLE_SOCKET`, and run `./bin/orca-ensemble --socket <that socket> start --language zh` with no project and no request. The design 8 guard runs first in `start`, so it prints the design 8 message on stderr and exits 1. Pass only on that exact message: the usage error means another (old) worker answered, because `--socket` puts the named socket first but the CLI falls through to other sockets when it is unreachable (src/cli/orca-ensemble.ts:21-41). To be sure the dev worker answered, first take its socket path from the dev worker's ready log (src/worker/main.ts:175-180) and send it one newline-JSON request directly (for example with `nc -U <socket>`), confirming it answers; only then run the CLI. Nothing can launch either way, because no project or request is given.
10. `rg -n "English" docs/designs` returns no hits (the canvas language controls X5-X8 are gone).
9. A separate reviewer subagent approves before merge.

## Not in scope

- Changing English prompt wording.
- Adding any other language.
- `docs/fork-review.md` (fork, F001) still mentions `prompt-zh.ts`; it stays as a dated review.
- Republishing the design canvas artifact: X5-X8 change the source files in docs/designs/project/ only; republishing is a follow-up.
- Retaking the English screenshots (`docs/images/team-editor.png` and others still show the language picker); follow-up.