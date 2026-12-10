# M6 cross-check (2026-12-10, on main b4a0504)

Read-only review of M6's umbrella and 13 feature plans by six Sonnet reviewers (per-feature reviewers took two to four plans each), then fixed in the same change. **Verdict:** no CRITICAL findings. About 38 verified findings (7 HIGH, 20 MEDIUM, rest LOW); all M6-owned ones are fixed in this change. Items owned by M2, M4 or M5 plans are listed below and not edited.

## Cross-plan findings (fixed)

| Id | Sev | Plans | Finding | Fix |
| --- | --- | --- | --- | --- |
| X1 | HIGH | umbrella, F20.1, F20.2, M4 F12.5 | Manual command events were kind `you`, so Activity's Commands filter (stored kind) would miss them; F5.6 allows only kind `command` | Kind `command`, actor `user`, `data.trigger: "manual"` |
| X2 | HIGH | umbrella 5.3 item 7, U4, F20.1 | Umbrella still listed a CLI `commands run` action against U4 | List-only; later verb = own F7.5 action; U4 rationale reworded |
| X3 | HIGH | F22.3, F22.4b, F22.4c | Undo `panelOnly` contradicted; `DecisionView` id and `counts` shape drifted | Only `duplicateAnswer` panelOnly; field `id`; full counts |
| X4 | HIGH | F21.2, F22.2 | A Jev send-back or pass logged as the owner's act | Jev paths carry actor `jev` and Jev text; F22.2 writes only `jev-decided` |
| X5 | HIGH | F22.3, F22.2 | No reuse lookup; mutual dependency with no order | `byDecisionId`, stated task order |
| X6 | HIGH | F22.4b, F22.2 | Disconnect could strand held duplicates | Buttons stay on held items; new scenario |
| X7 | MEDIUM | F21.1, F21.2 | `RECORDING_AVAILABLE` had two possible owners | F21.2 owns, F21.1 imports |
| X8 | MEDIUM | F22.1, F22.2 | Import cycle `jev.ts` and `decide.ts` | Leaf `src/shared/jev-points.ts`, `codegraph cycles` gate |
| X9 | MEDIUM | F22.2 | Effect registry after the tasks that need it | Registry first; tasks register own kinds |
| X10 | MEDIUM | D6, umbrella, 7 feature plans | Canvas row y both fixed and computed | y 7720 is a floor; D6 records the real bound |
| X11 | MEDIUM | S3, F21.3, F22.2 | S3 contradicted itself on opening files; wrong S3 ids cited | Hide links when no open capability; cite A1 and J2 |
| X12 | MEDIUM | D6, umbrella 3.7 | Archive Jev rows and switch had two owners | Split; F22.4c and F22.4a added |

## Per-plan items (fixed)
Stale code citations replaced by symbols (`advance`, `mail`, `runDetail`, event-log, `conductorStateRoot` path); shipped `factory-settings.ts` described correctly (intake, routing, gates, decisions, commands); command id rule is F5.6's `slug`; `inject` and `order` stay valid for `fallback`; F20.1 uses a local `live()` stub; F20.2 K2 re-rated 5 to 4; `askDecision(request)`; `resolveUiCheck` panelOnly; umbrella file list gains `jev-points.ts`, `stuck-decision.ts`, `decision-effects.ts`.

## Other milestones' fixes (not edited)
| Item | Owner | Gap |
| --- | --- | --- |
| Stuck swap needs `data.decisionId` and an eligible-models export | M5 F16.2 | Not in M5 plan; F22.3 Q3: stuck undoable only when the swap carries `decisionId` |
| `evidence`/`advice` card fields, `askDecision`, `commandSlot`, `registerSweeper`, step registry, digest `sections` | M2 F10, M4 F12.3, F15.2, F14.1, M5 F18 | Umbrella 5.3 gaps still unapplied; schedule before M6 build |

## Decisions
- F22.3 owns the applied-receipt type (recommended, approved).
- Not run: a plan validator (none found in the repo).
