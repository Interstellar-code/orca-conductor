# M7: v1.0 release (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all ten recommendations in section 7 accepted). Nothing here is built yet. All five features have first-draft plans (`M7F23.1` to `M7F23.5`, F23.3 included although decision 10 said it needed none), each awaiting EGM review. The M6 lines were confirmed against the approved M6 umbrella on 2026-12-09.
*   **Roadmap:** milestone M7 "v1.0 release", reached by Dec 31, one card: F23 "Real-backlog run, fixes, v1.0" (Dec 27 to 31): "This repo's own issues go through the factory end to end; what breaks gets fixed, then docs and the v1.0 release. Design: Everything. Needs: F1 to F22" ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW)).
*   **Covers:** F23, split into five features (section 4), plus every item the earlier plans leave without an owner that the v1.0 bar touches (section 2.2).
*   **Grounded in:** every board on the design canvas (`docs/designs/project/`): the Factory board with its nine tabs and Settings sections (`Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`), the four sidebar boards, `RunReportOutcome`, the preset flows in `WorkstreamFlow.js`, the `boardHidden` note in `canvas.json`, and the risks board's settled decisions ("Target: v1.0, fully working and polished, by Dec 31, 2026"; "The factory never merges or releases on its own"; "Telegram moves to v2"; "Jev in v1, ships switched off until the TypeSafe API is connected").
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) with its Errata, [M3-SidebarLive.md](./M3-SidebarLive.md), [M4-FullBoard.md](./M4-FullBoard.md), [M5-RunsUnattended.md](./M5-RunsUnattended.md) and their feature plans. The M6 umbrella ("Evidence and Jev": F20 Run command, F21 UI testing stage and evidence, F22 Jev decisions, undo, log) is approved (PR 56); this plan reads M6 from its roadmap cards and the M6 lines in sections 1.2 and 2.1 were confirmed against it on 2026-12-09. M7 edits none of those plans.

--------------------------------------------------------------------------------

## 1. Goal

M2 to M6 each prove one slice with a staged exit: one item ships (M2), from the sidebar (M3), on the full board (M4), overnight (M5), with evidence and Jev (M6). M7 proves **all of it together, on real work, for a week**, fixes what breaks, and ships it as **Conductor 1.0.0**.

**Success criterion (same as M2 to M6):** the design is the judge. v1.0 is the first release where the design is not a picture of the future: every element on every board is either drawn from live worker data and does what it says, in Orca, on this repo, or is listed in `boardHidden` as v2 or dropped with a reason. Nothing is hidden "until a later milestone" any more.

### 1.1 The v1.0 acceptance bar

v1.0 ships when all eight hold. Each line names how it is proven; F23.1 turns them into the checklist `docs/plans/M7-acceptance.md` and F23.5 ticks it at the Release gate.

| # | Bar | Proven by |
| --- | --- | --- |
| A1 | **Every board element is live or excused.** Walk the Factory board (Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings with every section), the four sidebar tabs and the run report against the live plugin. Each element is live, or is a `boardHidden` row whose owner is "v2" or "dropped" with a one-line reason. No row says M5, M6 or M7. | F23.1 audit table, owner walk-through in Orca |
| A2 | **Every milestone exit passes again, on real items.** Replay the accepted shipped branch of each M2 to M6 exit on backlog items: SVG display, read-only Settings, screenshots-only UI evidence and Jev advice or off are proven when those are the recorded predecessor verdicts. Link M6's separate decision-mode and Undo evidence; do not switch the backlog run to decide mode. | F23.2 run log, predecessor verdict and M6 evidence, item history, Activity |
| A3 | **The backlog ships through the factory.** At least 10 real issues of this repo enter through intake and reach the Release gate; at least 8 are merged by Rohit. All three presets carry at least one item (Development, Support, Docs). | F23.2 run log, GitHub |
| A4 | **Unattended for real.** Two nights with items in flight, no hands on the keyboard, and the next morning the board alone says what happened (M5 exit, again). | F23.2 run log |
| A5 | **The owner touches only two gates.** Across the normal run Rohit acts only at Plan approval and Release, factory-raised escalations and the logged Deploy step. The named, timestamped acceptance-replay actions in F23.2 are exempt from A5 only; N1 and N2 remain intervention-free. Any other step-in is logged as an intervention and filed as a `v1.0-blocker`. Every intervention's cause is fixed with a test or lowered by Rohit with a reason in the release notes. | F23.2 intervention log, F23.3 triage |
| A6 | **No open blocker.** Every defect found is triaged (F23.3); none labelled `v1.0-blocker` is open; every fix has a test in the matching suite. | GitHub label query, `npm test`, `npm run test:ui`, `npm run typecheck` |
| A7 | **Docs match the product.** README, release notes and AGENTS.md describe the factory as it ships; README screenshots are live captures, not designs; the design canvas and the roadmap show every feature done. | F23.4 checklist |
| A8 | **Installs and upgrades cleanly.** A Git install of the `v1.0.0` tag works in a clean Orca; an upgrade from 0.9.1 on Rohit's Mac keeps runs, archive, items and events; the rollback steps work. | F23.5 install and upgrade check |

### 1.2 Milestone exits that A2 replays

| From | Exit step, replayed on backlog items |
| --- | --- |
| M2 | A GitHub issue labelled `factory` runs Support end to end to the Release gate; a manual request runs Development through Plan approval to the Release gate. |
| M3 | One Support and one Development item driven from the sidebar alone, including the named, timestamped scripted pause, Plan approval, Undo and resume replay. |
| M4 | A workstream edited on the canvas or displayed as SVG if that is the accepted shipped branch, a wizard-made team with a "Starts when" role used by a stage, editable or read-only Settings as accepted, Archive search, follow-up run and Markdown export, Activity filtered to one item. |
| M5 | An out-of-credits swap, quiet hours, a slot wait, a stall-watch nudge and escalation, the 18:00 digest, a missing-skill warning. |
| M6 | A command run from a run's worktree (a known limit if Orca still gives no host proof, section 2.1 gap 6) and as a Command block; a UI check stage with the accepted screenshots-only or recording evidence at the gate; Jev advice or off as shipped. Link the separately accepted M6 decision-mode and Undo evidence; do not run decide mode during the backlog week. |

A step that cannot happen naturally on the backlog in the week (a usage limit, a stall) may be provoked on purpose, the way M5's S2 fakes a limit line, and the run log says so.

## 2. What M7 needs, and what it leaves out

### 2.1 What M7 needs from M2 to M6

M7 builds no factory feature. It needs each earlier milestone's exit met by Dec 26; anything not met becomes a `v1.0-blocker` on Dec 27 and goes through the F23.3 loop.

| Milestone | What M7 relies on | Used by |
| --- | --- | --- |
| M1 | `~/.orca-conductor`, run outcome and archive, runs list, `factory.json`, items and events | everything |
| M2 | Intake (manual and the `factory` label), routing, the workstream engine with exit checks, gates, retry cap, escalation, pause, the Approvals queue with Undo; the three preset flows and eight preset teams | F23.2 |
| M3 | Sidebar Overview, Inbox, Approvals, Runs; the run report's factory line | F23.2, A1 |
| M4 | The full board, Workstreams canvas edit and display, Teams editor and wizard, role start conditions, Settings shell and sections, Archive, Activity | F23.2, A1 |
| M5 | Limit detection and fallback chains, capacity, quiet hours, stall watch, notifications and the daily digest, skills scan | F23.2 (the nights), A4 |
| M6 | F20 commands in `factory.json` run in a run's worktree and as Command blocks (this repo's `unit`, `typecheck`, `e2e` checks); F21 UI check stage evidence for UI items; F22 Jev with its off state, log and Undo | F23.2, A1 |

**Gaps for M7 in the earlier plans** (each is small; M7 does not edit those plans, so Rohit's next EGM round on them picks it up):

1.  **This repo's own factory setup.** No plan writes this repo's `.conductor/factory.json`, workstreams and teams for the real run (presets installed, the `factory` label, commands `unit`, `typecheck`, `links`, `harness`; `e2e` added live). F23.1 owns it as setup, not as a feature.
2.  **The release version on "shipped".** The design's "shipped #34 in v0.5.16" was left out by M4 F12.2 Q7 ("a later feature can add `data.version`"). v1.0 must either draw it or excuse it (A1). First decided: a backlog item (section 7, decision 3). Changed by the owner on 2026-12-22: moved to v2, because items ship at the Release gate before their release version is set. The release notes list it as a limitation.
3.  **The Language switch** in the run report has no owner (M5 5.3 flag 9). Decided: `boardHidden` "dropped" for v1.0, candidate for v2.
4.  **Playwright coverage.** AGENTS.md "Covered so far" lists the sidebar, Session and Start tabs, Teams tab and team editor as not covered. The M3 and M4 feature plans add tests as they touch each screen; F23.1 checks none is left uncovered, and any gap is a `v1.0-blocker` (A6).
5.  **The Docs preset has never run live** (M2 item 8: "ships in M2 without running live"). Its first live run is in F23.2, on F23.4's docs.
6.  **"Run now" and "Run command" refuse in the installed app** (moved from M6 exit step 1 by the owner, 2026-12-22). Both shipped in 0.15.0, but Orca gives the plugin no host proof, so the installed plugin refuses to start them. M7 owns the live check, as part of M6.1. If Orca supplies the proof before the freeze, they are checked live. If not, v1.0 ships with this as a known limit: the issue is labelled `after-v1`, not `v1.0-blocker`, it is listed under Known limitations in the release notes, and it does not fail A1, A2 or A6. Commands that run as Command blocks and exit checks are not covered by this exception.

### 2.2 Out of scope for v1.0

These stay out, in `boardHidden` as "v2" or "dropped", and the release notes say so:

| Item | Why | Where it goes |
| --- | --- | --- |
| Telegram: one topic per work item, gates and replies by phone | Settled decision (risks board) | v2 |
| Jev's later decision points: model routing per task, test and CI failure triage, PR risk tier | Roadmap "v2, after the factory ships" | v2 |
| Remote hosts (Ubuntu server, host choice, host columns in Skills, "Capacity and hosts") | Mac only (M2 decision 2, M5 decision 8) | dropped for v1.0 |
| A conductor chat | None exists (M5 decision 6) | dropped |
| Language switch in the run report | No owner (gap 3) | dropped for v1.0, v2 candidate |
| Plan with AI and Enhance with AI | Later candidates (M4 decision 5) | v2 |
| Cost and tokens | Orca records neither | dropped |
| The illustrative Overview team cards | Drawn as illustration only | dropped for v1.0 |
| The `inject` decision point | No reader (M6 decision 9) | v2 |
| Factory on Windows, Linux, WSL or SSH workspaces | Mac only; team mode keeps its current platform support | dropped for v1.0 |
| New factory features found useful during the run | M7 only fixes; ideas become `after-v1` issues | v2 (the only later owner A1 accepts) |

## 3. The design, as the v1.0 checklist

M7 adds no screens. Its design work is the audit (A1): one table row per design element, grouped by board, with "live", "v2" or "dropped". The groups and where each group's elements come from:

| Board | Element source | Owner of the live version |
| --- | --- | --- |
| Header and status strip (every tab) | M2 3.1, M4 3.1, M5 3.1 | F12.1, F16.3, F17.1, F17.2 |
| Overview | M4 3.2, M5 3.2 | F12.2, F16.3, F17.2, F22 |
| Inbox | M2 3.2, M4 3.3 | F6, F12.6, F22 |
| Approvals | M2 3.3, M4 3.4, M5 3.3 | F10, F12.6, F16.3, F21, F22 |
| Workstreams | M4 3.5, M5 3.7 | F13.1, F13.2, F18, F19, F20 |
| Teams | M4 3.6, M5 3.6 | F14.1, F14.2, F16.3, F19, F21 |
| Runs and the run report | M4 3.7, M5 3.4 | F12.3, F16.3, F19, F20, F21 |
| Archive | M4 3.8 | F12.4, F21 |
| Activity | M4 3.9, M5 3.5 | F12.5, F16.3, F17.2, F18, F22 |
| Settings, every section | M4 3.10, M5 3.8 | F15.1, F15.2, F16.3, F17.1, F17.2, F18, F19, F20, F21, F22 |
| Sidebar (four tabs) | M3 section 3, M4 3.11 | F11.1 to F11.5 |
| Release version on "shipped" (Overview, Activity) | M4 F12.2 Q7 | v2 (owner, 2026-12-22) |

The roadmap boards change too (F23.4): every feature row done, M7 marked reached, and the "Planned: Software Factory (designs)" section of the README becomes the shipped factory.

## 4. Work breakdown

Five features. Each gets its own plan, `docs/plans/M7F23.<n>-<Name>.md`, in conductor-plan v1 format, except where noted.

### F23.1 Readiness: acceptance checklist, audit and backlog (Dec 26 to 27)

1.  Write `docs/plans/M7-acceptance.md`: A1 to A8 as checkboxes, the section 1.2 exit replay, and the A1 audit table (section 3), filled from the live plugin.
2.  Record which M2 to M6 exits were met by Dec 26; each unmet one is filed as a `v1.0-blocker`.
3.  Set up this repo's factory: use the Development, Support and Docs preset flows (the eight preset teams are built in; a project file of the same name replaces one), the `factory` label, the `unit`, `typecheck` and `links` commands (each installs dependencies first, since a stage worktree starts without them; Rohit adds `e2e` live in Settings on Day 1 as M6 exit step 1), the UI testing address for the harness (M6 exit step 2), capacity (4 in flight), quiet hours (22:00 to 07:00) and notifications as Rohit wants them for the week (gap 1).
4.  Seed the backlog (decision 1): 10 to 14 real GitHub issues of this repo, each sized to ship in a day, covering all three presets: features (for example the release version on "shipped"), bugs found by Dec 26, chores, and the v1.0 docs pages (F23.4) as Docs items. Issues are filed with their kind label only (`bug`, `enhancement`, `documentation`, `chore`); adding `factory` is the entry step Rohit takes per F23.2's day plan.
5.  Create the labels `factory`, `v1.0-blocker`, `after-v1`, `chore` and `ui` (the repo already has `bug`, `enhancement` and `documentation`, which F7's default routing uses).

Output: the checklist, the audit table, the seeded issues. No code.

### F23.2 Real-backlog run: protocol and exit criteria (Dec 27 to 30)

The run that proves A2 to A5.

1.  **Protocol.** Day 1 (Dec 27): Support items via the `factory` label, Development items via manual requests, at the settings set up in F23.1. Day 2 to 3: the rest of the backlog, the M4 exit steps (canvas edit, wizard team, Settings change) done on real items, two nights unattended. Day 4 (Dec 30): only items already in flight; nothing new enters at or after 12:00 (the code freeze, decision 4).
2.  **Run log** `docs/plans/M7-run-log.md`: one row per item (issue, preset, stages, rounds, run ids, time to Release gate, merged or not), one row per exit step replayed (1.2), one row per owner intervention (A5), one row per night (what moved, what waited, what the board said in the morning).
3.  **Exit criteria:** A2 to A5 met. If the factory cannot run at all for half a day, the run pauses, the cause becomes a `v1.0-blocker`, and the days after it shift; the bar does not shrink (decision 2).

### F23.3 Fix-triage loop (Dec 27 to 30, continuous)

1.  Every defect from the run, the audit or the docs walk becomes a GitHub issue with a severity: **blocker** (`v1.0-blocker`: an A-bar line fails, data is lost or wrong, the factory acts without the owner at a gate, a crash or stuck item without an escalation), **fix if cheap** (a wrong label, layout, copy), or **after v1** (`after-v1`: a new idea or an improvement).
2.  **Who fixes:** a blocker that leaves the factory able to run goes through the factory itself, as a Bug item routed to Support (dogfood). A blocker that stops the factory is fixed by hand on a branch, with a PR merged by Rohit, and logged as an intervention (decision 2).
3.  Every fix adds a test beside the matching suite (AGENTS.md "Testing & QA"), and for UI fixes a harness state and Playwright test.
4.  Daily at 18:00 the digest plus the open-blocker count is the triage view. From the inclusive 12:00 freeze, merge eligibility is F23.3's freeze mode; ordinary work must merge before it. Only explicitly owner-approved version/notes and roadmap publication PRs may additionally merge after it, each restricted to its exact F23.5 or F23.4 manifest and containing no product changes.

F23.3's detailed plan is `M7F23.3-FixTriage.md` (defect issue form, blockers script, freeze check); this section is its summary and the run log carries its records.

### F23.4 Docs and design canvas for v1.0 (Dec 28 to 30)

Written as Docs-preset items where possible (gap 5), reviewed by Rohit at the Release gate.

1.  **README:** "Planned: Software Factory (designs)" becomes the shipped factory: what it is, getting started on a project (install presets, the `factory` label, first item), the board and sidebar tour, Settings reference by section, the `orca-conductor` factory commands, Requirements (the factory is Mac only; team mode keeps its current platform list), what is not in v1.0 (2.2).
2.  **Screenshots:** live captures from v1.0 replace the design images in `assets/images` that the README uses (factory overview, runs, workstreams, sidebar), with the same alt-text care.
3.  **Release notes** `docs/releases/1.0.0.md`: what changed since 0.9.1, upgrade notes (new `factory.json` keys, new state files in `~/.orca-conductor`), known limitations, rollback.
4.  **AGENTS.md:** project overview mentions the factory; the UI testing "Covered so far" list is current; development commands are current.
5.  **Design canvas and roadmap:** `boardHidden` keeps only v2 and dropped rows; RoadmapTimeline and the roadmap dashboard show every feature done and M7 reached; the Features board's F18 and F19 cards lose the stale "conductor chat" and "Ubuntu server" text.

### F23.5 Packaging and the v1.0.0 release (Dec 30 to 31)

1.  Version `1.0.0` in `package.json` and `orca-plugin.json` (kept aligned); minimum Orca version raised only if an M2 to M6 feature needs a newer host API (decision 7).
2.  `npm ci`, `npm run build`, `npm run typecheck`, `npm test`, `npm run test:ui` green on the Mac; the tracked `dist/` rebuilt from the release commit, never hand-edited.
3.  **Upgrade check** under a scratch home (`HOME=<scratch>` or a second macOS user, because state follows the home folder and the plugin folder, not the Orca profile), seeded with a copy of the installed 0.9.1 folder: runs, archive, items, events and settings survive; the rollback steps in the release notes work.
4.  **Clean install check:** `orca plugin install https://github.com/Interstellar-code/orca-conductor` at the tag on the latest stock Orca (Rohit's Mac runs a fork; 1.4.259 is declared, not tested), with no Conductor state; the getting-started steps of the README work as written.
5.  **Release gate:** Rohit approves the branch rehearsal, upgrade and rollback before merge, with final A8 still open. Run the default release check before tagging, merge, tag and push the merged commit, run `--after-tag`, then install that exact tag in clean Orca. Record final A8 and publish the GitHub release only after it succeeds; the factory never tags or publishes.

### M7 exit (Dec 31)

A1 to A8 ticked in `M7-acceptance.md`, `v1.0.0` tagged and released by Rohit.

## 5. Order, and running alongside M6

```mermaid
flowchart LR
  M6[M2 to M6 exits<br/>by Dec 26] --> F231[F23.1 readiness<br/>Dec 26-27]
  F231 --> F232[F23.2 backlog run<br/>Dec 27-30]
  F232 <--> F233[F23.3 fix triage<br/>Dec 27-30]
  F231 --> F234[F23.4 docs, canvas<br/>Dec 28-30]
  F232 --> F234
  F233 --> F235[F23.5 package, release<br/>Dec 30-31]
  F234 --> F235
```

What can start before Dec 26, with no M2 to M6 code: F23.1 items 1, 4 and 5 (the checklist skeleton, drafting backlog issues as text, the labels), and F23.4's release-notes and README outline. The audit, the run and the screenshots need the built plugin.

F23.5's README "Releasing" text and AGENTS.md rows are written into its report and carried by F23.4's D1 and D3 items before the freeze, so F23.4 stays the only owner of those files.

**Collision points:** M7 owns `docs/plans/M7-*.md`, `docs/releases/1.0.0.md`, the version fields and the release commit. It touches README, AGENTS.md, `canvas.json` and the roadmap boards only in F23.4, after M6's last design change merges. Fixes in F23.3 touch any file, each through its own PR; `dist/` is rebuilt after every merge, never merged by hand.

## 6. Risks

1.  **M2 to M6 slip into M7's week.** Any milestone late by a day eats the run. Mitigation: F23.1 starts Dec 26 with the exit status; the slip orders already in M5 (risk 3) and M6 are the cuts, and each cut item moves to `boardHidden` as "v2" with Rohit's yes, recorded in the release notes as a known limitation.
2.  **The factory fixing itself.** A bug in the engine can stop the items that would fix it. The hand-fix lane in F23.3 is the escape hatch; every use is logged.
3.  **Too few natural events.** A week may produce no usage limit or stall. Provoke them on purpose (1.2) rather than leave A2 unproven.
4.  **Five working days over the holidays.** Weekends count as working days on this roadmap; Dec 31 is fixed by the settled decision. The bar wins over the date (decision 2).
5.  **Live-only behaviour.** Harnesses don't prove nights, limits or notifications. A4 needs two real nights on the Mac; Orca notifications while the app is closed may be lost (M5 risk 5), so the digest and Approvals stay the record.

## 7. Decisions

Accepted by Rohit on 2026-12-09 as recommended ("apply all"):

1.  **Backlog source.** The repo has no open issues today. Seed 10 to 14 real issues in F23.1 from the follow-ups the plans already name (release version on "shipped", Playwright gaps, defects found by Dec 26, the v1.0 docs pages), sized for a day each, across all three presets. Real work this repo needs, not demo requests.
2.  **Bar or date.** The bar wins. If A1 to A8 aren't met by Dec 31, ship `0.10.0` on Dec 31 as a release candidate and tag `v1.0.0` when the bar is met. The settled decision says "fully working and polished", so a date-only 1.0 would break it.
3.  *Superseded 2026-12-22: moved to v2 (section 2.1, gap 2).* **Release version on "shipped" (design "in v0.5.16").** Make it a Development backlog item (adds `data.version` to `conductor/shipped` from the Release gate). It's small, real, and dogfoods Development end to end.
4.  **Code freeze.** Dec 30 at 12:00 inclusive; ordinary work must merge beforehand, and no new item enters at or after the cutoff. The Release item enters at 11:30, not as a merge exemption. F23.3 defines blocker-fix eligibility and narrowly permits owner-approved version/notes and roadmap publication PRs only against their exact file manifests, with no product changes. If the bar is unmet, use decision 2's candidate path.
5.  **Jev in the run.** Record the accepted M6 predecessor verdict and the Dec 26 shipping state. Use advice mode if connected, otherwise off; never switch the backlog run to decide mode. Link the separate accepted M6 decision-mode and Undo evidence. Jev never decides merge, release, deletion or a plan gate.
6.  **Fix lane for factory-breaking bugs.** Fix by hand on a branch with a PR Rohit merges, logged as an intervention; everything else goes through the factory as a Support Bug item.
7.  **Minimum Orca version.** Keep 1.4.259 unless an M2 to M6 feature plan states a newer host API; F23.5 checks the built plugin against it on a clean install.
8.  **Distribution.** Git install of the `v1.0.0` tag with a GitHub release, the same as 0.9.1; no npm package.
9.  **Platform wording.** README says the factory is tested on macOS only; team mode keeps its current macOS, Linux and Windows (Git Bash) wording, unchanged and not retested in M7.
10. **Feature split.** The five features of section 4. All five get a feature plan; F23.3 gets one because it builds release tooling (a defect issue form, a blockers script and its test), which section 4 alone cannot carry.

No questions are open. Each feature plan raises its own.
