# M1F4: Factory settings file

*   **Author:** Rohit Sharma
*   **Status:** Approved
*   **Date:** 2026-12-08
*   **Layout:** EGM design doc; Tasks, Acceptance and Gates follow the [conductor-plan v1 draft](./draft-conductor-plan-template.md).
*   **Roadmap:** F4, milestone M1 “Foundations” ([Factory roadmap](../designs/project/RoadmapTimeline.dc.html))
*   **Team:** `.agents/teams/plan-build.team.json` · Mode: team · Rounds: 2 · Member plan approval: no
*   **Build after:** F1 ([Conductor rename](./conductor-rename.md), merged in PR #18)

--------------------------------------------------------------------------------

## Overview

F4 gives each Conductor project one file for factory settings: `.agents/factory.json`. The worker reads it, checks it against a schema, supplies defined defaults, and saves validated changes. Follow the established Zod pattern for `.agents/teams/*.team.json` without changing those files or the way teams load.

## The Problem

Conductor already separates project team definitions from worker state under `~/.orca-conductor/`, but has no corresponding file for factory settings. Without one checked contract, future callers would have to invent their own defaults and error handling. A malformed file must be diagnosable without the worker replacing the original and losing the owner's edits.

## Goals

- Define a checked v1 format and its defaults. Include only settings with defined semantics in F4, not a skeleton of every Settings screen.
- Give the worker a single way to read and save the project file. A missing file has defined behavior; a bad file is never silently overwritten.
- Keep project configuration separate from runtime state and secrets.

## Non-Goals

- No UI work; the Settings screens are F15. No `builder-ui` task.
- No work items or event log (F5), Teams editor or wizard (F14), or per-host skills scan (F19). They are downstream context, not F4 deliverables.
- No factory workflow execution, routing or gate enforcement in F4. The [factory concept](./draft-software-factory-concept.md) describes the eventual product, not the scope of this file's first version.

## Decisions

The owner delegated these decisions to the orchestrator, who approved them on 2026-12-08.

| Topic | Decision |
|---|---|
| Fields | V1 is exactly `{ "version": 1 }`. Do not reserve keys for the Settings screens. Add future compatible fields as optional with defaults so old v1 files still load; bump the version for breaking changes. Older workers reject unknown fields rather than discarding them. |
| Ownership | The file is Git-trackable project configuration. Each local workspace or worktree reads its own checkout. There is no machine settings layer, merge, or lookup in a different checkout. `~/.orca-conductor/` remains worker state. |
| Bad or missing file | Missing means effective v1 defaults with no write. Invalid/unreadable means a typed diagnostic and no effective settings. Save refuses to replace an invalid/unreadable file. |
| Access | Two worker-internal functions, tested directly; no production caller, frame API, CLI/socket method, change event, or watcher in F4. |

## Critical User Journeys

1. **A project has not configured the factory.** A worker caller reads its local workspace root and gets effective v1 settings marked as defaults. Reading creates neither `.agents/` nor `factory.json`.
2. **The owner edits the file with a text editor.** The next worker read sees the actual file. Invalid JSON, an unsupported version, or an unknown key returns the file path and the reason. Save leaves those bytes alone; correcting the file restores normal reads.
3. **An authorized worker caller saves.** Save checks the current file and incoming data, then creates or atomically replaces the file. Two calls targeting the same file cannot interleave their checks and writes.

## Technical Plan (Architecture)

### Schema and result contracts

Put `FactorySettingsSchema` and its inferred `FactorySettings` type in `src/shared/factory-settings.ts`. Use a strict Zod object with `version: z.literal(1)`; the default is `{ version: 1 }`. An existing document must supply the version explicitly; the default is for a missing file, not missing keys. After JSON parsing, report an integer version other than `1` as `unsupported_version` before applying the v1 shape. An absent, non-integer or non-numeric version, unknown field, or non-object document is `invalid_settings`.

Export `readFactorySettings(root: string): Promise<FactorySettingsReadResult>` and `saveFactorySettings(root: string, input: unknown): Promise<FactorySettingsSaveResult>` from `src/worker/factory-settings.ts`. `root` is an absolute local workspace/worktree root supplied by trusted worker code, never a request parameter. Use a discriminated `ok` result:

Export one `FactorySettingsErrorCode` union containing the five codes below, and one `FactorySettingsError<Code extends FactorySettingsErrorCode = FactorySettingsErrorCode>` type with `code: Code`, `path: string`, and `message: string`. Narrow read's error code with `Exclude<FactorySettingsErrorCode, "write_failed">`; save uses the full union.

| Operation | Success | Failure |
|---|---|---|
| Read | `ok: true`, `path`, `settings`, `source: "file" \| "defaults"` | `ok: false`, `error: FactorySettingsError<Exclude<FactorySettingsErrorCode, "write_failed">>` |
| Save | `ok: true`, `path`, `settings` | `ok: false`, `error: FactorySettingsError` |

For `path` on success or error, use the lexical `join(root, ".agents", "factory.json")` until `realpath` succeeds; use the resolved settings path immediately afterwards, including if its root fails the directory check. Use fixed messages, not raw JSON, JSON parser errors, Zod issues, unknown key names, or exception messages:

| Code | Message | Condition |
|---|---|---|
| `invalid_json` | `Factory settings are not valid JSON.` | Existing bytes are not valid UTF-8 without a BOM, or decoded text cannot be parsed. |
| `invalid_settings` | `Factory settings do not match the v1 schema.` | Existing JSON or save input fails the strict schema; unsupported integer versions get their own code. |
| `unsupported_version` | `Factory settings version is not supported by this worker.` | An object has an integer `version` other than `1`, whether from disk or save input. |
| `read_failed` | `Cannot read factory settings at this path.` | Root resolution or directory check fails, a path component is refused, or directory inspection, file inspection or read fails other than the missing cases below. Applies to a save checking its destination too. |
| `write_failed` | `Cannot save factory settings at this path.` | Creating `.agents/`, opening or writing the temporary file, closing it, or replacing the destination fails. |

Save validates incoming data before filesystem operations; invalid input uses the lexical path. Apply the same version classification and strict schema as on read. Return and serialize the parsed settings, not the original object. Callers are trusted worker code supplying ordinary JSON-shaped values; accessor, proxy, and custom serialization defenses are out of scope. Do not log, automatically repair, or return fallback settings on error. The caller decides how to present the diagnostic.

### Location and writes

- Resolve the root with `realpath`, then use `stat(resolvedRoot, { bigint: true })` to verify it is a directory and get its filesystem identity. Inspect `.agents/` and `factory.json` with `lstat`. Refuse a symlink or non-directory at `.agents/`; refuse a symlink or non-regular file at `factory.json`. A root alias is allowed because only the resolved root is used for I/O.
- Read on demand without a cache. `ENOENT` from inspecting `.agents/` or `factory.json` under the resolved root means missing, with no writes. Once a regular file is observed, all `readFile` failures, including `ENOENT` if it disappears, are `read_failed`. Root lookup failure is never missing config. Read bytes, decode with `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` so invalid UTF-8 throws and an initial BOM stays in the text, then use `JSON.parse`. Decode or parse failure is `invalid_json` and the file is not writable by the worker.
- Serialize saves in-process per root directory identity using the `dev` and `ino` pair from that `stat`. There is only one possible settings destination per root. This covers symlink aliases and variant spellings on case-insensitive local filesystems without merging distinct roots on a case-sensitive filesystem. The key does not change the resolved path used for I/O. Serialize the entire existing-file check and write. A failed operation does not poison the next save; release the entry when its last operation settles. Different keys do not share a queue. Serialize valid input as two-space JSON with a final newline.
- Create `.agents/` only when absent on an explicit save. Use non-recursive `mkdir` with the platform default mode (`0o777` before umask on POSIX). A subsequent write failure does not remove that directory. Extract `writeAtomic` unchanged from `src/worker/store.ts` into `src/worker/atomic-write.ts`. It opens `${file}.${process.pid}.${Date.now()}.tmp` with `wx` and mode `0o600`, writes, closes in `finally`, then renames it over the destination. An open collision fails without retrying or unlinking that path. After a successful open, unlink on failure is best-effort; suppress unlink errors and propagate the failure from the write/close/rename sequence as the existing helper does. The worker maps any resulting exception to `write_failed`. Keep the two existing Store callers on the same implementation.
- These checks apply to paths as observed. The worker does not coordinate with other processes or enforce containment if another process swaps a parent directory between validation and I/O. F4 does not support concurrent Git/editor mutation of the target or its parent directories.

```mermaid
flowchart LR
  Root[Trusted local workspace root] --> Worker[Worker read and save]
  Worker --> Schema[Strict Zod v1 schema]
  Worker -->|Read or atomic replacement| File[.agents/factory.json]
  Worker -->|File, defaults, or typed diagnostic| Caller[Internal caller]
```

### Store impact

`codegraph impact Store` reported 115 affected symbols spanning `store.ts`, API, runtime, collaboration, and other callers. `codegraph impact writeAtomic` reported 14 affected symbols, including `Store.save`, `Store.updateIndex`, their callers, and `tests/updates.test.ts`. The extraction changes no Store method signature, data format, or behavior. The two direct call sites stay where they are and import the same helper implementation from its new home.

## Alternatives Considered

| Alternative | Benefit | Why not in F4 |
|---|---|---|
| Define the full Settings canvas schema now | Gives F15 a predeclared format. | Field semantics and defaults would be promises before the features that use them. The approved v1 is version-only. |
| Overlay machine settings onto the project file | Can represent per-host variation. | No F4 field is machine-owned. A second source and merge order would make the same project resolve differently across machines. |
| Return defaults for invalid files with a warning | Lets callers continue without correcting the file. | Callers could mistake misconfiguration for valid defaults. Only an absent file gets defaults. |
| Ship frame handlers, a CLI, or a watcher now | Gives manual and external clients direct access. | F4 has no such caller. This would establish write permissions and event contracts without a client to exercise them. |

## Non-Functional Requirements

- Develop and test with Node 22.12+ on 22.x or Node 24 LTS and npm. Keep the existing Node 20 worker bundle target. Use the existing Zod and Vitest dependencies; no new dependencies or platform-specific CLI.
- Never treat runtime state, credentials, or personal settings as project configuration.
- No on-disk migration or cleanup on activation, read, or rollback. Older Conductor builds without F4 leave `.agents/factory.json` alone. Workers with the v1 reader fail explicitly on configurations they cannot interpret.

## Detailed Implementation Plan

### Target Files to Create or Modify

| File | Action | Change and reason |
|---|---|---|
| `src/shared/factory-settings.ts` | Create | Add the strict v1 Zod schema, inferred type, and `defaultFactorySettings(): FactorySettings`, returning a fresh object. |
| `src/worker/atomic-write.ts` | Create | Move `writeAtomic(file: string, text: string): Promise<void>` here, without adding options or changing behavior. Both writers need the same replacement guarantees. |
| `src/worker/store.ts` | Modify | Import the moved helper; remove its old definition and imports used only by it. Preserve `save` and `updateIndex` behavior. |
| `src/worker/factory-settings.ts` | Create | Own path validation, parsing, typed results, and serialization of read/check/write cycles for saves. Import the shared schema/default helper and the moved writer. |
| `tests/factory-settings-schema.test.ts` | Create | Verify default isolation and strict input parsing with fixed values. |
| `tests/factory-settings.test.ts` | Create | Exercise both worker functions with isolated local roots and controlled filesystem failure; no live Orca dependency. |
| `dist/worker.mjs` | Modify if regenerated bytes differ | Regenerate with `npm run build`. The new settings functions have no production caller in F4. |
| `fork-inventory.json` | Modify | Keep F018 as `kind: "docs"` for the plan and review records. Add a separate `kind: "feature"` entry using the next free F-number at build time (F019 is reserved for F5). List the new files, the Store extraction (`modified` with a `change` line), and `dist/worker.mjs` (`modified` with a `change` line) if its bytes differ. Retain historic rows in prior entries. |

The build may regenerate `dist/agent-team.cjs`, `dist/orca-conductor.cjs`, `dist/panel.html`, `dist/team-editor.html`, `dist/run-report.html`, and the ignored intermediates `build/frames/panel.js`, `build/frames/team-editor.js`, `build/frames/run-report.js`. Run it in the clean, integrated build worktree. Only `dist/worker.mjs` may differ in the F4 PR. If an unrelated artifact differs, stop and diagnose the build input before proceeding; do not hand-edit a bundle or discard another contributor's changes.

### Verification Plan

- Schema: `npm test -- tests/factory-settings-schema.test.ts`.
- Worker filesystem: `npm test -- tests/factory-settings.test.ts`.
- Unchanged Store regression suites: `npm test -- tests/updates.test.ts tests/worker.test.ts`. Run the full activation cases on POSIX with `/bin/bash` and `mkfifo` available. The existing Windows guard skips the activation suite, not the atomic collision cases for run and index writes.
- Lead: `npm run typecheck`, `npm run build`, and `node scripts/fork-inventory-check.mjs`. Review the generated worker artifact; there is no UI or live Settings smoke test in F4.

## Tasks

Roles come from `.agents/teams/plan-build.team.json`. No `builder-ui` task. Members modify only the files listed for their task; as allowed by `builder-core` instructions, Tasks 1 and 3 explicitly assign the listed focused test file to the core builder alongside its source. The lead owns generated output and inventory. Test cases and expected outcomes below are part of each task's Done when.

In the user-confirmed team brief, copy Gate 3's exact test, typecheck, build, inventory, and cycle commands, explicitly replacing the team's generic whole-suite and dev-harness steps for F4. Run Tasks 1–3 in the same build worktree with disjoint file claims; builders leave changes uncommitted and report their focused evidence. The lead adds the feature inventory entry and generated output in Task 4. After Task 5 and Gate 3, the lead makes one implementation commit on the build branch containing source, tests, any bundle change, and the feature entry together. Do not commit partial file changes without their inventory entries. Before the PR, the lead records the implementation commit hash in the new feature entry's `commits` array, reruns `node scripts/fork-inventory-check.mjs`, and commits that metadata-only update separately; a commit cannot record its own hash.

### 1. Pin the v1 data contract

- **Role:** `builder-core`
- **After:** none
- **Files:** `src/shared/factory-settings.ts`, `tests/factory-settings-schema.test.ts`
- **Done when:** `FactorySettingsSchema` accepts `{ version: 1 }` only; default calls produce independent `{ version: 1 }` objects. Fixed tests reject missing/string/unsupported version and extra keys, arrays, and `null`. `npm test -- tests/factory-settings-schema.test.ts` and `npm run typecheck` pass.

### 2. Move the atomic writer without changing Store behavior

- **Role:** `builder-core`
- **After:** none
- **Files:** `src/worker/atomic-write.ts`, `src/worker/store.ts`
- **Done when:** `codegraph impact Store` and `codegraph impact writeAtomic` have been refreshed for the build checkout, and both existing call sites still use the unchanged implementation. `npm test -- tests/updates.test.ts tests/worker.test.ts` passes without changing existing tests; this includes the run and index temporary-file collision cases. `npm run typecheck` passes.

### 3. Implement scoped worker reads and saves

- **Role:** `builder-core`
- **After:** 1, 2
- **Files:** `src/worker/factory-settings.ts`, `tests/factory-settings.test.ts`
- **Done when:** the worker exposes only the two typed functions in the Technical Plan, and the following cases pass in `npm test -- tests/factory-settings.test.ts`, followed by `npm run typecheck`:
  - An existing root without `.agents/`, and one with `.agents/` but no file, each reads `{ version: 1 }` with `source: "defaults"` and creates nothing. An existing valid file reads with `source: "file"`; editing it to invalid JSON before the next read produces `invalid_json`, not a cached value. Check that successful read and save via a root alias return the resolved file path.
  - Explicit save creates the file as `{\n  "version": 1\n}\n`; a read in another root is still missing, and repeated save with valid input succeeds. Invalid incoming input leaves the existing file unchanged.
  - `saveFactorySettings(root, { version: 2 })` returns `unsupported_version` with the lexical path and no filesystem I/O. For `{ "version": 1.5 }`, `null`, and `[]`, test `invalid_settings` both as save input and as file contents. For each file fixture, read and save with valid input both report `invalid_settings` and preserve the original bytes.
  - Malformed JSON, `{ "version": 1, "extra": true }`, `{ "version": 2 }`, and a missing version return `invalid_json`, `invalid_settings`, `unsupported_version`, and `invalid_settings`, respectively. Save with valid input returns the same diagnostic for each existing bad file and preserves its exact bytes. Put a distinctive string in the malformed JSON and in an unknown key; neither appears in the returned message. Missing root returns `read_failed` with the lexical path; a regular `.agents` entry or directory at the settings path returns `read_failed` with the resolved path. On POSIX, assert refusal of a linked `.agents/` and linked config file, with sentinel bytes unchanged outside the root; on Windows, use a junction for the directory case.
  - A root alias resolving to a regular file returns `read_failed` and the path derived from the resolved root, not the lexical alias.
  - UTF-8 BOM and an invalid UTF-8 byte in an otherwise valid document each yield `invalid_json` on read, and a refused save preserves the exact bytes. Simulate an existing regular file disappearing before its contents can be read. Read and save return `read_failed` with the resolved path and fixed message; save does not recreate the file.
  - Use a partial Vitest mock of `node:fs/promises`, forwarding all unmodified operations to the actual functions. Reject the selected replacement `rename`; assert `write_failed`, previous bytes unchanged, and no new temp file when cleanup succeeds. Restore rename and verify the next save succeeds and replaces the bytes with canonical JSON.
  - Repeat the failing rename on a project without `.agents/`; the new directory remains, with no destination or temp file.
  - Use a real directory symlink on POSIX or a junction on Windows to overlap two saves to the same destination. Hold the first save at its atomic replacement, then start a save via the alias and one in a separate root. The separate root must finish while the barrier is held. Put invalid bytes at the shared destination after the first rename has completed but before releasing the first save. Assert the alias save returns `invalid_json` and preserves those bytes. Assert results and file contents, not the order of filesystem inspections. Use bounded barrier waits and release and settle all started work in `finally`.
  - Repeat with a one-shot failing rename: start the alias save while the first is held, then release the first with the injected failure. Assert the first save returns `write_failed` and the overlapping alias save succeeds and produces canonical bytes. Do not assert filesystem call order.

### 4. Integrate and record the shipped files

- **Role:** lead
- **After:** 3
- **Files:** `fork-inventory.json`, `dist/worker.mjs` (if build output changes)
- **Done when:** `npm run build` succeeds. F018 remains the docs entry. The next free F-number at build time (excluding the reserved F019) is a new `kind: "feature"` entry. It records `src/shared/factory-settings.ts`, `src/worker/atomic-write.ts`, `src/worker/factory-settings.ts`, `tests/factory-settings-schema.test.ts`, and `tests/factory-settings.test.ts` as added; `src/worker/store.ts` as modified with a `change` line; and `dist/worker.mjs` as modified with a `change` line only if regenerated bytes differ. `node scripts/fork-inventory-check.mjs`, `npm test -- tests/factory-settings-schema.test.ts tests/factory-settings.test.ts tests/updates.test.ts tests/worker.test.ts`, and `npm run typecheck` pass in the build branch. If inventory reports unrelated worktree files, record the exact failures; do not edit those files.

### 5. Review the behavior and scope

- **Role:** `reviewer`
- **After:** 4
- **Files:** no edits; inspect only the F4 changes.
- **Done when:** the reviewer confirms that the two direct Store calls use the extracted writer, bad files cannot be overwritten by a worker save that reads them, and no UI, public write surface, or machine override was added. Independently run `npm test -- tests/factory-settings-schema.test.ts tests/factory-settings.test.ts tests/updates.test.ts tests/worker.test.ts` and `npm run typecheck`; both pass.

## Acceptance

1. Worker reads the Git-trackable file relative to the selected local workspace or worktree. Missing config is normal and never creates a file on read.
2. Strict v1 accepts only `{ "version": 1 }`. Rejected files yield a path and typed diagnostic and keep their original bytes after a refused save.
3. Explicit validated worker saves are serialized per destination, replace atomically, and leave the previous file intact on failed replacement.
4. Existing Store persistence tests pass unchanged; no Settings UI, CLI, plugin request handler, change event, watcher, or machine merge ships.

## Gates

1. **Before build:** owner-approved plan and EGM review outcome recorded. Confirm F1 is merged.
2. **Before handing the build to review:** all task checks, existing Store suites unchanged, `npm run build`, and fork inventory check are green.
3. **After review, before opening the build PR:** the lead runs `npm test -- tests/factory-settings-schema.test.ts tests/factory-settings.test.ts tests/updates.test.ts tests/worker.test.ts`, `npm run typecheck`, `npm run build`, `node scripts/fork-inventory-check.mjs`, and `codegraph cycles`. This is F4's plan-specific gate: use the named suites instead of an unfiltered `npm test`; skip dev harness builds because there is no UI change. Report any flagged cycle and verify whether it is a runtime import or `import type` before acting on it. Record the results and reviewer approval in PR evidence. The build team stops before GitHub writes and live Orca actions; no approval is implied for merge or release.

*Drafted with EGM.*
