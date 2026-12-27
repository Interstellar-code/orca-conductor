# M7: backlog for the v1.0 run

Written 2026-12-24 for F23.1. Thirteen open issues of this repo for F23.2, within the 10 to 14 of decision 1 in [M7-V1Release.md](./M7-V1Release.md): seven Support, four Development, two Docs. The issues hold the details; all five labels exist.

An issue enters the factory when the owner adds the `factory` label. #291 already has it.

| Issue | Preset | Size | What |
| --- | --- | --- | --- |
| [#313](https://github.com/Interstellar-code/orca-conductor/issues/313) | Support | 1 day | A factory item can reach the Release gate with its fix never committed. `v1.0-blocker`; fix by hand before other items enter |
| [#291](https://github.com/Interstellar-code/orca-conductor/issues/291) | Support | half a day | Help does not list the `skills` commands. Already at the Release gate |
| [#288](https://github.com/Interstellar-code/orca-conductor/issues/288) | Support | half a day | Pause factory disappears after a failed or expired review. UI bug |
| [#290](https://github.com/Interstellar-code/orca-conductor/issues/290) | Support | half a day | A rejected plan that lands on a gate sends no notification |
| [#292](https://github.com/Interstellar-code/orca-conductor/issues/292) | Support | up to 1 day | `tests/intake-api.test.ts` fails while removing its folder |
| [#300](https://github.com/Interstellar-code/orca-conductor/issues/300) | Support | 1 day | Unit tests fail at random at full speed. After #292 |
| [#314](https://github.com/Interstellar-code/orca-conductor/issues/314) | Support | half a day | Command results fail when another save holds the lock for 80 ms |
| [#294](https://github.com/Interstellar-code/orca-conductor/issues/294) | Development | half a day | Let a lead change the file list of a task |
| [#295](https://github.com/Interstellar-code/orca-conductor/issues/295) | Development | half a day | Check the plan's file limits before kickoff |
| [#296](https://github.com/Interstellar-code/orca-conductor/issues/296) | Development | 1 day | A lead's question ends `orca-conductor wait`. Not together with #294: both change `collab.ts` |
| [#118](https://github.com/Interstellar-code/orca-conductor/issues/118) | Development | 1 day | Archive delivered approval audit records after 90 days. Never undelivered ones |
| [#293](https://github.com/Interstellar-code/orca-conductor/issues/293) | Docs | half a day | Bring the 1.0.0 release notes up to date. The upgrade now starts from 0.15.5, not 0.15.2 as the issue says |
| [#315](https://github.com/Interstellar-code/orca-conductor/issues/315) | Docs | half a day | Give every hidden design element an owner and a reason |

Notes:

1. #313 comes first. Until it is fixed, check each item's worktree for a commit before approving its Release gate.
2. F23.2 needs one Development item entered as a manual request (step M2.2). Use #295 for it.
3. The two Docs items replace the drafts D1 to D3 of [M7F23.1-Readiness.md](./M7F23.1-Readiness.md): the README already describes the shipped factory and AGENTS.md lists the current tests.
4. Not in the run: #76 (v2), #130 (`after-v1`), #129 (cleanup), and #160, whose fix is merged and waits for the owner's live check.
5. #121 has the owner's decision of 2026-12-23 but is not marked for this run. Add it if a slot is free, not together with #118, #294 or #296.
