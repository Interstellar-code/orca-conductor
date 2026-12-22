# M7 acceptance checklist

## Checks

1. T1/R1: An ordinary pending brief keeps its confirmation hint and stops an idle wait.
2. T1/R1: A stored factory lead reaches sessions, status and idle wait without any confirmation hint or brief stop.
3. T2/R2: Failed mail still fails and reaches the host log with prefix, code and reason.
4. T2/R2: Staffing and advance failures retain the run ID, cause and message in the fake host log.
5. T2/R2: No worker TypeScript makes a direct log, warn or error console call.
6. T3/R3: The exported comparator ignores frame scratch files and reports different bytes, missing and extra files without changing the target.
7. T4/R3: Snapshots reject missing folders, ignore locks and temporary files, protect input, preserve privacy and detect equal-size edits, missing files and lost index keys without rejecting additions.
8. T5/R3: The offline link command accepts duplicate heading anchors, images, fences and URLs, then reports each bad target with its source line.
9. T6/R4: All package commands bootstrap, intake stays, Docs matches its preset and capacity, quiet hours and demo match decisions 3–4 without owner choices.
10. T7: The suite names all five scenarios and the two visual cases have named macOS references.
11. T8/R5: Both guides name all checks and the draft names current features, upgrade baseline and limitations.

## Assumptions and separate checks

Use Node 24 or supported 22. T3 exports compare(expectedDir, actualDir) returning an array of difference lines, possibly async. T7 reference paths include scenario IDs. Scripts are standalone Node files. T1 negative control: M7_NEGATIVE_CONTROL=confirmed makes the ordinary fixture already confirmed and should fail the brief assertion.

T9 reviewer checks help and confirm behavior, every failure message including staffing and log wiring, script safety, cleanup, unreadable inputs, schemas and routing, all five actual Overview tests including overflow and picture quality against Factory.dc.html, and every documentation claim against R5 and section 2.2. The lead runs Acceptance separately, including the actual dist comparison, browser tests, site facts and repository links. Live checks stay with the owner.

## Test command

`node tests/acceptance/m7/check.mjs`

Exit 0 for eleven passes, 1 for evaluated assertion failures, 2 for setup or collection errors. No retries. Install only if node_modules is missing.

## Protected

The whole tests/acceptance/m7 directory including check.mjs, plus package-lock.json and tsconfig.json. Vitest config discovery is disabled. package.json is a T3 deliverable, not the runner; reviewer checks its only change is the script.
