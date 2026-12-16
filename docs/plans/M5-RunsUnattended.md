# M5: Runs unattended (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all ten recommendations in section 7 accepted). M5 ships in two pull requests (decision 12); part 1 is built on the shared M5 branch. Each feature has its own reviewed plan before it is built.
*   **Roadmap:** milestone M5 "Runs unattended", four cards: F16 "Fallback chains, credit limits", F17 "Capacity, quiet hours, stall watch", F18 "Notifications, daily digest", F19 "Skills scan per host" ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW)).
*   **Covers:** the four cards, split into nine features, a spike and a design pass (section 4), plus every item the M2, M3 and M4 plans hand to "M5", "F16", "F17", "F18" or "F19" (section 2).
*   **Grounded in:** the Factory board (`Factory.dc.html`): the header chip and strip, Overview's automation node, Approvals' "Retry on Opus 5.5", the run report's members ("Members 4 · 1 replaced", "Skills: codegraph"), Activity's stall-watch and fallback rows, and Settings › Automations (Quiet hours, Stall watch, Daily digest), Agents (agent table, Fallback chains, "When a member runs out", Limit messages), Capacity and hosts, Notifications, Skills, Gates' limits note and Decisions › "Stuck or out of credits". The role panel's "Fallback model" in `docs/designs/src/wsflow/app.tsx`. The settled decisions on the risks board and risk R4.
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) with its Errata, [M3-SidebarLive.md](./M3-SidebarLive.md), [M4-FullBoard.md](./M4-FullBoard.md) and their feature plans. Where a feature plan refines its umbrella, the feature plan wins. M5 edits none of those plans; section 5.3 lists what they should add when next edited.

--------------------------------------------------------------------------------

## 1. Goal

M2 makes one item ship with Rohit watching. M3 and M4 put the sidebar and the full board on top. M5 makes the factory **safe to leave alone**: when an agent runs out of credits, its roles move to the next model; the factory never starts more than its limits allow; it stays quiet at night; a team that goes silent is nudged and then escalated; Rohit hears about what needs him, and a daily digest says what shipped; and each role's skills are checked against what is installed on the Mac.

**Success criterion (same as M2 to M4):** the design is the judge. M5 is done when every element the M4 plans hid "until F16 to F19" is drawn from live worker data and does what it says, in Orca, on this repo. Elements that belong to M6, M7 or v2 stay hidden (section 3 names each one and its owner).

**M5 exit:** Rohit leaves two items in flight overnight and, the next morning, from the board alone:

1.  Sees that a member hit its usage limit: the run report shows the member "out of credits" and its replacement on the fallback model with the open tasks moved over; Activity has the "Moved ui from … to …" row; the header chip says which model is limited and when it resets.
2.  Sees that nothing new started between 22:00 and 07:00, that a third routed item waited for a free slot ("2 of 2 slots"), and that it started once one freed.
3.  Finds a stage whose team went silent: Activity shows "Stall watch nudged …" once, then the item escalated after the second nudge, and the Orca notification for it arrived at 07:00, not at night.
4.  Reads yesterday's 18:00 digest (what shipped, what waits for him) grouped by project.
5.  Opens Settings › Skills, sees what the Mac has, and the role panel warns about a role whose skill is missing.

## 2. What M2, M3 and M4 hand to M5

Items those plans name for "M5", "F16", "F17", "F18" or "F19". M5 owns them.

| From | What M5 does | Feature |
| --- | --- | --- |
| M2 3.1, M4 3.1, F12.1 Q6, D4 B2 | "6 of 6 slots" on the header strip's In flight tile (M4 draws "6 items") | F17.1, live with F17.1b |
| M2 3.1, M4 3.1, F12.1, D4 B1 | Header chip "Haiku 5.5 limited · resets 15:00 →", opens Settings › Agents | F16.3 |
| M2 3.5, F10 item 11, F11.2, F12.6 | "Retry on another model": F10's `retryModel` label becomes a real action | F16.2b, F16.3 |
| F5.6 decision table | The `stuck` decision point ("Stuck or out of credits") gets its readers | F16.2b, F17.2 |
| F5.6 Settings table | `factory.json` keys for Agents, Capacity, Notifications, Skills (none in v1) | F16.2, F17.1, F18, F19 |
| F5.7 decision 6, non-goal 1 | Per-role fallback model (dropped from presets) | F16.3 |
| M3 3.5, F11.5, F12.3, D4 | Run report: member "out of credits", "replaced", "Members 4 · 1 replaced" | F16.3 |
| M3 3.5, F11.5, F12.3, F14.2, D4 | Run report: per-member "Skills: …" chip | F19 |
| F12.5, D4 V4 | Activity rows "Moved ui from … to …" (F16) and "Stall watch nudged …" (F17) | F16.3, F17.2 |
| F12.2, D4 O3 | Overview's automation node says "sweeps intake, nudges teams" | F17.2 |
| F9 item 7, F15.2 Decision 4, D4 | Third limit in the Gates note: "stall watch after 2 nudges" | F17.2 |
| F15.1 Decision 6, `HIDDEN_SECTIONS`, D4 S4 | Automations: Quiet hours block, Stall watch and Daily digest rows | F17.2, F18 |
| F15.1 `HIDDEN_SECTIONS` | Sections `agents` (F16), `capacity` (F17), `notifications` (F18), `skills` (F19) register in the F15 shell | F16.3, F17.1, F18, F19 |
| F15.2 hidden points | Settings › Decisions shows the `stuck` point's fallback once it has a reader | F16.3 |
| F13.1, F13.2 | The gate block's "Settings › Notifications" sentence | F18 |
| F12.1 note | The item-state icon legend (▶ ◷ ! ▲ ✓) moves to Settings › Notifications | F18 |
| F14.1, F14.2, D4 T3 | Role panel "Fallback model" | F16.3 |
| F14.2 Q (skills list), Q (lead tools) | Settings › Skills, the scan, missing-skill warnings; revisit lead and candidate tools | F19 |
| F8 non-goal 4 and 5, F7 non-goal 6, F9 non-goal 2 | Per-workstream caps and items-in-flight limits; stage skill checks | F17.1, F17.1b, F19 |
| F6 non-goal 4, S0 rows 3 and 5 | Stall watch, Quiet hours, Daily digest automations | F17.2, F18 |
| F9 non-goal 4 | Notifications for gate waits and escalations, including the GitHub comment | F18 |

These stay out of M5: Jev's call on "wait or switch" and every Jev row (F22, M6); Run command and Settings › Commands (F20, M6); UI testing evidence (F21, M6); Telegram (v2).

## 3. What the designs ask for, screen by screen

Owner column: the M5 feature that builds it, or the later feature and milestone. "Needs" names where the data comes from. **New** marks a concept the M5 roadmap cards do not mention. **Changed** marks a design element M5 builds differently because of a settled decision.

### 3.1 Board header and status strip

| Concept | Owner | Needs |
| --- | --- | --- |
| "6 of 6 slots" on In flight (strip) and the header count | F17.1 (text), F17.1b (live) | F8 counts (M4 F12.1), the limit from F17.1's `api.capacity`, a number once F17.1b's engine applies it |
| "Haiku 5.5 limited · resets 15:00 →" chip; one chip per limited model, the earliest reset first; opens Settings › Agents | F16.3 | F16.1 limit state (`api.limits`) |
| Paused banner wording during quiet hours: "Quiet hours until 07:00: nothing new starts" (**new**: the design has no quiet-hours banner) | F17.2 | F17.2 hold reason, F12.1 banner |

### 3.2 Overview

| Concept | Owner | Needs |
| --- | --- | --- |
| Orca automation node "every 5 min · sweeps intake, nudges teams" | F17.2 | stall watch on |
| Team card state "out of credits" or "waiting for a reset" (**new**: the cards have working, waiting on checks, idle) | F16.3 | F16.1 |

### 3.3 Approvals

| Concept | Owner | Needs |
| --- | --- | --- |
| "Retry on Opus 5.5" on escalation and rework cards: the next model in the chain for the lead | F16.2b worker, F16.3 label | F10 `retryModel`, F16.2 chain |
| New escalation reasons, one wording table in D5: `out-of-credits` (chain exhausted or policy "Ask me"; Retry on a free model, Take over), `agent-off` (Retry, Take over) and `stalled` (two nudges, no progress; **Take over only**, no Retry, because the stalled team is still running and a Retry would start a second lead) | F16.2 declares them, F16.2b raises the first two, F17.2 `stalled` | F10 `CARD_ACTIONS` entries, F5.6 code list |
| Escalation reason `skill-missing` (**new**, decision 11): a stage's skill is on no agent of its team; Retry, Take over | F16.2 declares it, F19 raises it | F19 scan |
| "Held for you" card (**new**, decision 11): an item held by Decisions › stuck; Retry on a free model, Take over; no notification, no automatic resume | F16.2b worker, F16.3 screens | F10 queue, a new card kind (declared in F16.2) |
| Jev "Switched ui to Sonnet 5.5 instead of waiting" decision row with Undo | Hidden until F22 (M6) | F22 |

### 3.4 Runs and the run report

| Concept | Owner | Needs |
| --- | --- | --- |
| Member "out of credits" note: "Hit the Claude · Haiku 5.5 usage limit (resets 15:00). The fallback chain moved the role to Claude · Sonnet 5.5 as ui 2; its open tasks went with it." | F16.3 | F16.2 swap record on the run |
| "Members 4 · 1 replaced", the replaced member greyed, legend "out of credits" | F16.3 | F16.2 |
| "Answer ui 2 →" for the replacement member | exists after M4 F12.3 | none |
| Per-member "Skills: impeccable, codegraph" chip | F19 | F14.2 role skills, F8 stage skills, F19 scan |
| Host choice "Ubuntu server" in Where; Language switch | Dropped (Mac only, M2 decision 2); Language has no owner (section 5.3, flag 9) | none |

### 3.5 Activity

| Concept | Owner | Needs |
| --- | --- | --- |
| "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5 · #52 · usage limit, resets 15:00 · fallback chain" (kind Conductor) | F16.3 | F16.2 event |
| "Stall watch nudged bug-fix · #40 · no output for 15 min after the e2e failure" (kind Automations) | F17.2 | F17.2 event |
| "Jev: switch ui now, don't wait" (Decisions) | Hidden until F22 | F22 |
| "Daily digest" row that opens the digest (**new**, decision 7) | F18 | F18 |
| "Started Build; could not check OMP" (**new**, decision 11) | F19 | F19 scan |

### 3.6 Teams (role panel)

| Concept | Owner | Needs |
| --- | --- | --- |
| "Fallback model" on a role (overrides the model's chain for that role) | F16.3 (decision 5) | new optional `Role.fallback`, edited after F14.2 |
| Warning on a role whose skill or MCP server is not installed on the Mac | F19 | F14.2 fields, F19 scan |
| "is missing on the Ubuntu server" | Dropped (Mac only) | none |

### 3.7 Workstreams

| Concept | Owner | Needs |
| --- | --- | --- |
| Gate panel sentence "You get an Orca notification; Settings › Notifications" | F18 | F18 settings |
| Stage skills warning when a stage gives a skill the Mac lacks | F19 | F8 `blocks[].skills`, F19 scan |
| "Waiting to start" list: queued items with the limit that holds each, beside the hand-off reasons (**new**, decision 11) | F17.1 | F17.1 `api.capacity`; until F17.1b the only limit is one item per workstream |

### 3.8 Settings

| Section and concept | Owner | Notes |
| --- | --- | --- |
| Automations › Quiet hours (22:00 to 07:00, "nothing new starts, work in flight goes on, gates wait for you") | F17.2 | Applies to stage starts, the intake sweep's precheck and notifications |
| Automations › Stall watch row ("every 15 min, after 2 nudges it escalates", last run "6 min ago · 1 nudge") | F17.2 | **Changed** (decision 2): runs in the worker's engine tick, "Conductor · no agent", not as an Orca automation with Claude Haiku |
| Automations › Daily digest row ("every day at 18:00", On switch) | F18 | **Changed** (decision 2): built by the worker, "Conductor · no agent" |
| Agents › agent table: Claude, Codex, Gemini, OpenCode, OMP; On switch, models it may use, default effort | F16.3 (UI), F16.2 and F16.2b (worker) | `src/worker/model-choices.ts`, `orca-models.ts`; a stage whose team uses an agent that is off escalates `agent-off` at start (**new**, F16.2b) |
| Agents › "At once" per agent (0 to 6, 0 means none) and the "lowest limit wins" note | F17.1b | Each admission applies its own project's value to the Mac-wide count, so the stricter project waits sooner; footer "counted across this Mac" (V13) |
| Agents › Fallback chains (model, up to 2 fallbacks, Used by, Now) | F16.3, F16.2 | `factory.json` `fallbacks` |
| Agents › "When a member runs out": Switch now, Wait if reset ≤ 30 min else switch, Ask me | F16.2 (members), F16.2b (leads), F16.3 | This policy decides first; after Ask me or an exhausted chain, Decisions › stuck (`decisions.stuck.fallback`: Escalate to you or Hold the item for you) decides (V3); "Ask me" escalates `out-of-credits` |
| Agents › Limit messages per CLI, "+ Add a phrase", "Also counts: failed right after start, twice on the same model" | F16.1 (built-in list from S2), F16.3 (edit) | R4 |
| Agents › "Jev makes this call first …" | Hidden until F22 | the note reads "This rule applies: Decisions are off" (V3) |
| Capacity and hosts › Items in flight (1 to 12), Development / Support / Docs at once | F17.1 | **Changed**: section is "Capacity", in the Factory group beside Automations, Intake, Notifications and Archive (Agents and tools holds Agents and Skills); caps (0 to 6) are listed per workstream the project has, not three fixed names (workstreams are generic, M2 decision 1) |
| Capacity and hosts › Team runs host, Conductor host | Dropped (Mac only) | none |
| Notifications › A gate waits for me; An item escalates (switch "Also comment on the GitHub issue", off by default, `notifications.escalationIssueComment`, V9); Something ships (via digest, no separate switch); An agent runs out of credits; During quiet hours ("Hold until the hours end") | F18 | "Orca notification and a line in the conductor chat" becomes "Orca notification" (decision 6). D5 rewrites the quiet-hours text to "From 22:00 to 07:00 nothing reaches you; it arrives at 07:00, as one summary when several wait" (D5-b); notifications defer on `quietNow(...).active`, also when the factory is paused (V7) |
| Notifications › item-state icon legend (from F12.1) | F18 | none |
| Skills › scan ("Mac 2 min ago", Rescan), table: skill or tool, kind, agents that can use it, given to; "How a member gets its skills" | F19 | S1 findings M6 (call shapes), F14.2 `ENFORCEMENT` |
| Skills › Ubuntu column, "Ubuntu 3 min ago" | Dropped (Mac only) | none |
| Gates › "Three limits … stall watch after 2 nudges …" | F17.2 | F15.2 Decision 4 |
| Decisions › "Stuck or out of credits" fallback row (its own setting `decisions.stuck.fallback`: Escalate to you, Hold the item for you) | F16.3 | F15.2 shows a point once it has a reader; the path stays patchable (V3) |
| Decisions › modes, thresholds, Jev | Hidden until F22 (M6) | F22 |

## 4. Work breakdown

One spike, one design pass and nine features. Each feature gets its own plan, `docs/plans/M5F<n>-<Name>.md`, in conductor-plan v1 format.

### S2. Spike: limits, member swap, notifications (can start now)

1.  R4: the exact limit and reset phrases of Claude Code, Codex, Gemini, OpenCode and OMP, from their docs and source where public; where a reset time appears and in what format.
2.  Where the worker can see them: a terminal member's screen (`adapter.readTerminal`), a chat member's conversation (`orcaConversation` in `src/worker/transcripts.ts`), and Orca's status for "failed right after it started".
3.  Can a member be ended and a replacement started in the same worktree with another model, and does `agent-team` deliver the open tasks to it (code reading of `collab.ts` and one live test)?
4.  `notifications.show` (`src/worker/adapter.ts`): does a click open anything, and does Orca drop notifications while the app is closed?
5.  What `orca skills installed` and `orca mcp list` return on the Mac, if S1 finding M6 did not record it.

Output: `docs/plans/M5S2-LimitsSpike.findings.md`. Note: S1's finding ids M1 to M6 are not milestones; this plan cites them as "S1 finding M6".

### D5. Design pass

One PR on `Factory.dc.html` and `app.tsx` that restores, from the pre-D4 commit named in D4's `boardHidden` note, exactly the parts section 3 gives to F16 to F19, with this plan's changes (it restores whole only the sections D4 deleted: Settings › Agents, Capacity, Notifications, Skills and the Limit messages drawer; in sections D4 kept and rewrote it ports the hidden rows into D4's version and checks D4's other edits are unchanged, V4; it also reserves the M5 states row, 5.4 item 7, and draws the GitHub switch and quiet-hours hold switch): no Ubuntu host or host columns, Stall watch and Daily digest as "Conductor · no agent", Capacity caps per workstream, Notifications without "conductor chat", the quiet-hours banner, the three escalation cards with one wording table. It removes those rows from `boardHidden`. Feature plans then add only their new states.

### F16.1 Limit detection and limit state (worker)

Read the turn's outcome first (Claude and Codex count a phrase only when the turn failed; OMP reports no outcome, so its text alone decides), match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model". Record limits machine-wide in `~/.orca-conductor/limits.json` (model, since, resets at, source). Events, `api.limits`, `orca-conductor limits`.

### F16.2 Fallback chains and the member swap (worker)

`factory.json` gains `agents` (agent on/off, models, default effort), `fallbacks` (per model, up to two) and `onLimit` (switch, wait-if-reset-within, ask). A member that hits a limit is ended and replaced as "ui 2" on the next model with its open tasks; that is **not** a rework try (decision 4). Waits until a reset when the policy says so. When no model is free or the policy is Ask me, its tasks stay open and the lead is told. Declares every M5 escalation code (`skill-missing` included) and the "Held for you" card kind, but raises none of them. Until F16.2b lands, a lead that hits its limit is not restarted, gets no new card and behaves as today.

### F16.2b Lead restart and Retry on another model (worker)

Plan: [M5F16.2b-LeadRestart.md](./M5F16.2b-LeadRestart.md), split off F16.2 on 2026-12-16 (owner). A lead that hits a limit restarts the stage on the next model, which is **not** a rework try (decision 4), or waits for a near reset. A stage whose team uses an agent that is off escalates `agent-off` at start. Reads the `stuck` point: escalation reason `out-of-credits` when the chain is exhausted or the policy is Ask me, or the quiet "Held for you" card when the point says hold. "Retry on another model" behind F10's Retry.

### F16.3 Limits and fallbacks on screen

Settings › Agents (agent table without At once, chains, policy, limit messages), the header chip, "Retry on X" labels, run-report member states, Activity rows, Overview team-card state, Decisions › `stuck` row, the "Held for you" card, and the role panel's "Fallback model" with the new optional `Role.fallback` field.

### F17.1 Capacity

`factory.json` `capacity` (items in flight, a cap per workstream id) and the agent At once values as one worker module with the admission check `canAdmit`; `api.capacity`; the text "N of M slots" on the board; the "Waiting to start" list in Workstreams; Settings › Capacity. Nothing enforces the limits yet, and the screens say so.

### F17.1b Capacity admission

The engine calls that check in place of its fixed "one item per workstream" rule, at entry, at a hand-off and at each stage launch; capacity cycles read the caps; "N of M slots" goes live; the At once column in Agents.

### F17.2 Quiet hours and stall watch

Quiet hours as a start hold beside pause (stage starts, the intake precheck and notifications); stall watch on the engine tick: a stage whose team shows no progress for the set time is nudged, and after the second nudge escalates `stalled`. Automations rows, Overview's "nudges teams", Activity rows, the third limit in Gates.

### F18 Notifications and daily digest

Settings › Notifications (with the state legend), Orca notifications for gate waits, escalations and limits, the GitHub comment on an escalated item's issue, quiet-hours deferral, and the 18:00 digest grouped by project (notification plus an Activity row that opens it), and the gate panel's sentence.

### F19 Skills scan

Scan the Mac's skills and MCP servers per agent, Settings › Skills with Rescan, missing-skill warnings in the role panel, on stage blocks and as a stage-start problem (`skill-missing`; an agent that cannot be read only warns), and the per-member skills chip in the run report.

### M5 exit

Section 1's five steps on this repo, seen in Rohit's daily use in Orca on the Mac after part 2 (decision 12); there is no separate live-check gate per feature or per pull request.

## 5. Running alongside M2, M3 and M4

M2, M3 and M4 are complete and on main, so nothing in M5 waits for them. Settings PR 1 (section files) and Settings PR 2 (#251, the save path; 5.4 item 10) are merged to `origin/main`; M5's Settings tasks need them on the shared M5 branch (5.4 item 13). D5 does not.

### 5.1 What can start now

| Work | Why it is safe |
| --- | --- |
| **S2 spike** | Reads CLIs, docs and Orca only. |
| **D5 design pass** | Design canvas files only; D4 is on main. |
| **F16.1 detection** (matchers, phrases, `limits.json`) | New files (`src/shared/limits.ts`, `src/worker/limits.ts`); the hook into member status reads only the adapter. |
| **F19 scan** (worker side) | New files; reads `orca skills`/`orca mcp` only. F14.2's `Role.skills` is on main for the warnings. |
| **F18 digest builder** | A pure function from events and items to text; F5 events exist. |
| **F16.2 tasks 1 and 2** (schema commit, escalation codes) | Additive shared types. F16.3, F17.1, F17.2 and F18 wait for them. |

### 5.2 What M5 needs from M2, M3 and M4 (the contracts)

"Provided" means it is on main. "**Gap**" means the M2 to M4 plans did not have it when M5 was planned; section 5.3 says whether main has it now and who adds it.

| M5 feature | Needs | From | Provided? |
| --- | --- | --- | --- |
| F16.1, F17.2 | Read a member's screen or chat; member status listener | code today (`orcaConversation`, `main.ts` listeners, `mainAgent.outcome`) | Partly: `adapter.readTerminal` shows one stray line for OMP (S2 V1), so F16.1 task 5 adds `adapter.readScreen` through the CLI; F17.2 task 3 uses it and waits for it |
| F16.1 | A failed-start signal per model | F8 `lead-never-started` | Partly: leads only. **Gap 1**: members |
| F16.2b | A stage restart on another model for the lead | F8 `StageRunner` | **Gap 2**: no model override on a stage start |
| F16.2b | A credit restart that is not a rework try | F5.6 rework rule, F9 | **Gap 3**, partly closed: opening a block counts, a restart inside its visit does not |
| F16.2b | Retry with a model | F10 Retry (`retryModel` is a label only) | **Gap 4**: action carries no model |
| F16.2 | New escalation reasons `out-of-credits`, `agent-off`, `stalled`, `skill-missing` | F5.6 `awaiting.code` list; F10 `CARD_ACTIONS` | Card actions provided (additive table). **Gap 5**: the code list is a closed enum with no stated rule for additions |
| F16.2, F17.1, F18, F19 | New optional `factory.json` sections | F5.6 decision 4 (strict, additive later keys) | Provided; an older worker rejects the file (K4), so all M5 keys land in one schema commit (decision 3) |
| F16.2b, F17.2 | The `stuck` point read by the engine | F5.6 table names F16 and F17 as readers | Provided |
| F16.3, F17.1, F18, F19 | Register a Settings section, save its values and remove its `HIDDEN_SECTIONS` row | M4 F15.1 Decision 4; Settings PR 1 and PR 2 | Provided: `HIDDEN_SECTIONS` and the section files (PR 1), the save path and the path registry with segment paths (PR 2) are on main (5.4 item 10) |
| F16.3 | Header chip slot, strip text | M4 F12.1 | Partly: the header and strip exist, with no chip slot (5.3 item 22) |
| F16.3 | Member states in the run report | M3 F11.5, M4 F12.3 | Provided as hidden. **Gap 6**: who owns "replaced" (F11.5 says F19; M4 and D4 say F16) |
| F16.3 | A fourth edit to `Role` in `src/shared/team.ts` | M4 collision point 3 (F5.7, F13.5, F14.2 in order) | **Gap 7**: F16's field is not in that order |
| F17.1b | An admission seam in place of "one item per workstream" | F8 item 11 | **Gap 8**, still open: the rule is fixed in `src/shared/engine.ts`; capacity-cycle detection assumes 1 |
| F17.2 | One start-hold check shared by pause and quiet hours | F9 pause, F6 `factory pending` exit 4 | **Gap 9**, partly closed: `startHold` exists (pause only); some places still read the pause directly |
| F17.2 | An engine tick to hang the stall watch on | F8 `engine.onTick` | Provided |
| F17.2 | The third limit in the Gates note | M4 F15.2 Decision 4 | Provided (`Gates` in `sections/gates.tsx` shows two limits) |
| F18 | Comment on a GitHub issue | F6 GitHub client (`gh api`) | **Gap 10**, closed: `addComment` is in `src/worker/github.ts` |
| F18 | Every gate, escalation and ship event carries `projectId` | F9 scope, F5.6 events | Provided for new events |
| F18 | "A line in the conductor chat" | none | **Gap 11**: no plan has a conductor chat (decision 6) |
| F19 | `Role.skills`, MCP fields, `ENFORCEMENT` table, the skills list call | M4 F14.2, S1 finding M6 | Provided |
| F19 | Stage skills | F8 `blocks[].skills` | Provided |

### 5.3 What M5 asked the M2 to M4 plans to add

Those plans are built and merged, so nothing more comes from them. "On main" at the end of each item says whether the code has it now; what is missing belongs to the M5 plan named there.

1.  **F8:** start failures are recorded per member and model, not only for the lead (Gap 1). On main: no; F16.2 carries it.
2.  **F8:** `StageRunner` accepts an optional model for the lead, recorded on the run (Gap 2). On main: no; F16.2b carries it (`StageRunner.start` in `src/worker/stage-runner.ts` takes the model from the team file only).
3.  **F5.6 rework rule:** a restart caused by a limit (`cause: "limit"`) does not add a try (Gap 3). On main: partly. `openBlock` (`src/shared/engine.ts`) spends the try, so a restart inside the same visit adds none; there is no `cause` and no test. F16.2b carries both.
4.  **F10:** Retry accepts an optional `model`; M2 sends none (Gap 4). On main: no; `retryModel` is still a label only. F16.2b carries it.
5.  **F5.6:** "later features add `awaiting.code` values additively; views show an unknown code with the generic escalation card" (Gap 5). On main: partly. `ITEM_AWAITING_CODES` (`src/shared/item-flow.ts`) is a closed list without the M5 codes; the approval queue turns a code it does not know into a card with no actions. F16.2 task 2 adds the codes and the `held` card kind.
6.  **M3 F11.5:** "replaced" is F16's, per-member skills are F19's (Gap 6). On main: plan text only; the split stands.
7.  **M4 umbrella collision point 3:** add F16 (`Role.fallback`) after F14.2 (Gap 7). On main: plan text only; `Role.fallback` does not exist yet (F16.3).
8.  **F8:** admission goes through one function `canAdmit(projectId, workstream)` that returns "one per workstream" in M2; cycle detection reads its cap (Gap 8). On main: no. One per workstream is fixed in `src/shared/engine.ts`; F17.1 task 1 builds the function and F17.1b task 1 makes the engine call it.
9.  **F9:** one `startHold(projectId, now)` read by the engine and by `factory pending`; M2 returns pause only (Gap 9). And **M4 F12.3** non-goal 2 gives "the Language switch and host choice" to F16 and F17: host is dropped (Mac only), and Language has no owner; list it as a later candidate. On main: partly. `startHold` and `startAllowed` are in `src/worker/gates-settings.ts` (pause only), but some engine code and all intake code still read the pause directly; F17.2 tasks 2 and 4 own the rest.
10. **F6:** the GitHub client exposes issue comments, even if only F18 calls it (Gap 10). On main: yes: `addComment` and `listComments` in `src/worker/github.ts`.
11. **M2 umbrella 3.8 and S0:** Stall watch and Daily digest run in the worker (decision 2 here), so S0 rows 3 and 5 need no Orca automation. On main: plan text only; holds.
12. **F8 (M2-36):** `StageRunner.start(effect, { model?, cause?, successorRunId? }), with a pending replacement intent persisted before launch (F16.2b Requirement 2)`; a run ended `replaced` with `supersededBy` is not a stage close (no exit check, no `team/finished`). Replaces the wording of item 2. On main: partly. A run ended `replaced` is already followed through `supersededBy` (`src/worker/engine.ts`); the start options and the replacement intent are not there. F16.2b carries them.
13. **F5.6 (M2-40):** a reserved "Actions M5 writes" table: kind `conductor` (`limit-hit`, `limit-cleared`, `member-swapped`, `stage-restarted`, `limit-wait`, `limit-resumed`, `slot-wait`, `quiet-started`, `quiet-ended`, `notify-failed`), `automation` (`stall-nudged`, `digest-built`), `github` (`comment-failed`). On main: no. `FACTORY_EVENT_ACTIONS` (`src/shared/work-items.ts`) is closed and has none of them. `tests/event-log.test.ts` compares the list with the table in the M2F5.6 plan, so each writer also appends its actions to the M5 additions there and leaves the M2 plan alone. Each writer adds its own: F16.1 `limit-hit` and `limit-cleared`, F16.2 the swap, restart and wait actions (F16.2b writes `stage-restarted`), F17.1b task 1 `slot-wait`, F17.2 tasks 2 and 3 `quiet-started`, `quiet-ended` and `stall-nudged`, F18 `notify-failed`, `digest-built` and `comment-failed`.
14. **F6, F9 (M2-43):** the `pausedReason` unions add `"quiet-hours"`; M2 never emits it. On main: yes, except `BlockedIntakeRow.reason`, which F17.2 task 4 adds.
15. **F10 (M2-46):** `AutomationName` adds "Stall watch" and "Daily digest", worker-owned rows enabled from `factory.json`. On main: yes for the names; the rows are F17.2's and F18's.
16. **F5.6 (M2-47):** decision 4 names the M5 case: nine optional sections land in one commit with `version: 1`, and saving omits any section equal to its default. On main: no; F16.2 task 1 carries it.
17. **M3 (M3-10):** F11.2, F11.4 and F11.5 name the M5 plan that flips each hidden-element assertion (F16.3, F17.2, F19). On main: plan text only; each M5 plan flips its own assertions.
18. **M3 F11.2 (M3-11):** the Retry label comes from one `retryLabel(card)` helper; an unknown escalation code renders the generic card. On main: partly. `retryLabel` is in `src/ui/panel/approval-card.tsx`; for unknown codes see item 5.
19. **M3 F11.3, F11.4 (M3-12):** `factory.pausedReason.*` reserves `quiet-hours`; `header-banner.tsx` draws one banner with a paused or quiet variant from `FactoryStatusView.hold`. On main: no. `factory.pausedReason` has no `quiet-hours` text and `FactoryStatusView` no `hold`; the banner is drawn in `src/ui/panel/header-state.tsx`. F17.2 owns all three.
20. **M3 F11.5 (M3-13):** the member tile keeps `memberTone` as its only tone source and the native title as tooltip, so F16.3 and F19 add one branch or line each. On main: yes: `memberTone` in `src/ui/run/common.tsx`.
21. **M4 F12.1 (M4-3):** F18 task 9 solely adds the Activity `digest?` route, decoding and route key handling, and mounts the digest view in Activity after F12.1 and F12.5; its feed-click and Back proof restores feed state. `section` ids include `agents`, `capacity`, `notifications`, `skills`. On main: partly. A settings `section` is any string in the board route; the digest route is F18 task 9's.
22. **M4 F12.1 (M4-4):** the header chip row renders chip slots (F16.3 adds `limit-chips`); one `inFlightText(summary, capacity?)` gives "N items" until F17.1b makes a limit apply ("N of M slots"). On main: no chip slots and no `inFlightText`; F16.3 adds the chips, F17.1 task 5 the slots text.
23. **M4 F12.5 (M4-5):** the action row table is additive; F16.3, F17.2 and F18 each lift or add their rows, and Not in scope names which. On main: yes: `activityFilterOf` maps by event kind, so new actions need no table row.
24. **M4 F12.2 (M4-6):** `OverviewTeamState` is open to `"limited"`; F17.2 task 7 extends the Overview contract and live worker projection for automation sublines and the Automations tile after F12.2, with projection tests. On main: no. `OverviewTeamState` is a closed union; F16.3 adds `limited`, F17.2 task 7 the projection.
25. **M4 F15.1 (M4-7):** Automations supports worker-owned rows ("Conductor · no agent", a real switch) beside the read-only Orca rows; F17.2 and F18 add theirs. On main: no. Automations is a read-only table; F17.2 task 6 and F18 add the worker-owned rows.
26. **M4 F15.2 (M4-8, V3):** the `stuck` row joins Decisions when F16.2b serves its reader, offering Escalate to you and Hold the item for you; `decisions.stuck.fallback` stays patchable. On main: partly. `decisions.stuck.fallback` is in the schema; the row and its patchable path are F16.3's.
27. **M4 F14.2 (M4-9):** `PANEL_SECTIONS` keeps a slot after "Opens as" (F16.3); `CapabilityField` takes an optional `warnings` prop (F19); Q4 is answered by F19 Requirement 14. On main: partly. `CapabilityField` exists (`src/ui/team/RoleFields.tsx`) without `warnings` (F19); there is no `PANEL_SECTIONS` (F16.3 places its field itself).
28. **M4 F13.1, F13.2 (M4-10):** the gate panel has a line slot under "Escalate after" (F18), and block tags take a tone (F19). F19 task 10 shares warning data with the read-only inspector and the edit inspector (editing shipped with F13.2). On main: partly. The gate panel shows "Escalate after" (`src/ui/board/workstreams/`), with no line slot (F18) and no tag tone (F19).
29. **M4 F12.3 (M4-11):** the moved `Members` component reads `run.members[]` through one model; F16.3 and F19 add fields, no second tile. On main: yes: one `Members` in `src/ui/run/report.tsx`.
30. **M4 D4 (M4-12 to M4-15):** `boardHidden` carries the pre-D4 commit in its own `source` field; task 7 notes D5 R16.3h restores `Role.fallback` and lists removed helpers; Decision 14 reserves the M5 row (item 7 of 5.4); S7's Decisions table leaves room for an eighth row, `stuck` (F16.3, M5). On main: partly. `boardHidden` has the commit in `source`, and y 6200 is free; the `stuck` row is D5's.

Items 1 to 4, 8 and the rest of 9 are not on main, so F16.2b, F17.1b and F17.2 reopen merged M2 code; their plans name the files and keep the existing engine tests green.

### 5.4 Collision points and file ownership

1.  **New files, owned by M5:** `src/shared/limits.ts`, `src/worker/limits.ts`, `src/worker/fallback.ts`, `src/worker/capacity.ts`, `src/worker/start-hold.ts`, `src/worker/stall-watch.ts`, `src/worker/notify.ts`, `src/worker/digest.ts`, `src/worker/skills-scan.ts`, and settings section files under `src/ui/board/settings/sections/` (one each: `agents`, `capacity`, `notifications`, `skills`).
2.  **`src/worker/collab.ts`:** F16.2 task 5 lands the member swap; F16.2b task 1 adds the lead path after it; F19 task 6 follows both merges and records skills on fixed-role dispatch and initial stage-lead creation.
3.  **`src/shared/factory-settings.ts`:** one schema commit adds every M5 key (decision 3), first in F16.2.
4.  **`src/shared/team.ts`:** F16.3 adds `Role.fallback` (F14.2 is merged); M6 adds `Role.ui` after `Role.fallback`.
5.  **M4 UI and integration files** (`src/ui/board/`, `src/ui/run/`, `src/ui/team/`): M5 adds states and the integration edits they need; the owning M4 features are merged. F18 task 9 owns digest route, decoding, key and Activity mounting; F17.2 task 7 owns the Overview worker projection and shell tile integration; F17.1 task 5 adds the "Waiting to start" list to the Workstreams tab, and F19 task 10, later in the same files, joins warning data to the read-only inspector and the edit inspector. D5 is the only M5 edit of `Factory.dc.html` and `app.tsx`.
6.  **Tracked `dist/` bundles:** rebuild after merging, never resolve by hand.
7.  **M5 canvas row (V10):** D5 reserves y 6200, below D4's maximum occupied bottom y 6100 (Settings safety); x = 1480 × n: F16.3 at 0, F17.1 at 1 (F17.1b adds to the same board), F17.2 at 2, F18 at 3, F19 at 4. Each feature registers its own entry after D5 task 6; the merged layout must not overlap.
8.  **M5 canvas exit:** after all five feature boards merge, the owner patch-publishes the changed canvas files with the final `canvas.json` and checks the merged layout live. Separate from D5's restore check.
9.  **M6 seam:** F22.2 hooks F16.2's `onMemberLimit` ahead of the Agents policy after F16.2, F16.2b and F19 merge, apart from F21.2's task-done hook. M5 adds no Jev behavior.
10. **Settings saves and section files:** both Settings PRs are merged to `origin/main`. Settings PR 1 (#250, merged as `bffa18b`) split `settings-tab.tsx` into `src/ui/board/settings/sections/<id>.tsx`, with `sections/index.ts` as the only section list. Settings PR 2 (#251, merged to `origin/main` as `f4d9f55`, `docs/plans/BoardSettingsProposeConfirm.md`) delivers the one save path, first for Intake, Gates, Decisions and Archive: controls edit drafts, "Review changes" proposes all drafts of a project at once, and the verified sidebar confirms or declines the whole (Rohit, 2026-12-16). The Settings tasks of F16.3, F17.1, F17.1b, F17.2, F18 and F19 need PR 2 on the shared M5 branch (item 13); their other tasks do not wait. No M5 plan builds a direct-save handler. Its "Extension contract" binds them: a path is a list of segments, never a dotted string; each path has one registry entry (`src/shared/board-settings.ts`) with section, card label and value text; rules across keys live in F16.2's schema; every section, Automations included, gets the draft props. PR 2 also owns `controls.tsx` (`Switch`, `Stepper`, `SelectField`, `TextField`, `FieldError`); F17.2 task 6 adds `TimeField`, which F18 task 8 reuses. `isRegistered(id)` in `sections/index.ts` is F18 task 7's.
11. **Engine files (`src/shared/engine.ts`, `src/worker/engine.ts`, `src/worker/stage-runner.ts`):** edited one plan at a time, in this order: F16.2b, F17.1b, F17.2, F19 task 5. F17.1 reads them and edits none.
12. **Board reads:** a new `api.*` read is joined in `createApi` (`src/worker/api.ts`) and works on the board only when its name is in `boardMethods` (`src/worker/main.ts`).
13. **Shared M5 branch:** all M5 plans of part 1 build on one shared branch, which reaches `main` as the first of two pull requests (section 7, decision 12). It started from `origin/main` at `bffa18b` (Settings PR 1). The lead merges `origin/main` at `f4d9f55` (Settings PR 2, #251) or later into it before the first Settings task; "merged" between M5 plans means present on that branch.

### 5.5 Order

Every M2, M3 and M4 box below is merged. F16.2's schema commit (task 1) and codes (task 2) go first in the F16.2 box, because F17.1 and F17.2 need them too. F16.2b comes after all of F16.2 and before the work that needs the lead restart, `out-of-credits`, "Held for you", Retry on a model or its engine edits: F16.3 tasks 6, 8 and 10, F17.1b task 1, F17.2 task 2 and F19 tasks 5 and 6.

```mermaid
flowchart LR
  S2[S2 spike] --> F161[F16.1 detection]
  F161 --> F162[F16.2 chains, member swap]
  F162 --> F162B[F16.2b lead restart, Retry]
  F8 --> F162B
  F162B --> F163
  F162B --> F171B
  F162B --> F172
  F162B --> F19
  F8[M2 F8, F10] --> F162
  F162 --> F163[F16.3 on screen]
  F151[M4 F15.1, F12.1, F12.3] --> F163
  F142[M4 F14.2] --> F163
  PR1[PR 1, merged] --> PR2[PR 2, merged]
  PR2 -->|Settings tasks| F163
  PR2 -->|Settings tasks| F171
  PR2 -->|Settings tasks| F172
  PR2 -->|Settings tasks| F18
  PR2 -->|Settings tasks| F19
  F162 --> F171
  F162 --> F172
  F162 --> F18
  F162 --> F19
  F163 -->|At once column| F171B[F17.1b admission]
  F171 --> F171B
  F8 --> F171[F17.1 capacity]
  F9[M2 F9] --> F172[F17.2 quiet hours, stall]
  F171B --> F172
  F172 --> F18[F18 notifications, digest]
  F6[M2 F6] --> F18
  F142 --> F19[F19 skills scan]
  F12125[M4 F12.1 and F12.5] --> F18T9[F18 task 9 digest integration]
  F18 --> F18T9
  F122[M4 F12.2] --> F172T7[F17.2 task 7 Overview projection]
  F172 --> F172T7
  F131[M4 F13.1] --> F19T10[F19 task 10 block warnings]
  F19 --> F19T10
  F132T7[M4 F13.2 task 7] --> F19EDIT[F19 tasks 10 and 12 edit integration and proof]
  F19T10 --> F19EDIT
  D4[M4 D4] --> D5[D5 design pass]
```

Three lanes: limits (F16.x), capacity and quiet (F17.x, then F18), skills (F19). They meet at the M5 exit.

## 6. Risks

1.  **Detection is guesswork (R4).** Limit messages differ per CLI and change between versions. S2 fixes the list; the start-failure rule is the fallback signal; owners can add phrases. Whether a real limit reports a failed turn is unverified until one is captured; F16.1 logs a phrase seen without a failure.
2.  **The member swap** touches the busiest file (`collab.ts`) late. If S2 shows the swap is unreliable, the fallback is: end the member, mark its tasks open, and let the lead reassign them on the next model.
3.  **Settings needs PR 2 on the M5 branch.** PR 1 and PR 2 (#251, `docs/plans/BoardSettingsProposeConfirm.md`) are merged to `origin/main`; the shared M5 branch gets PR 2 by a merge of `origin/main` before the first Settings task (5.4 item 13).
4.  **Quiet hours and gates.** Gates keep waiting at night and on main the 4 h "escalate after" clock keeps running. F17.2 holds the clocks during quiet hours, with no switch, so no gate or stage timeout escalates at 03:00. Work a running team still has to do, staffing its members included, goes on.
5.  **Notifications while Orca is closed** may be lost (S2 item 4). The digest and Approvals stay the record.
6.  **Live check:** harnesses don't prove limits or nights. Rohit's daily use is the live check (decision 12); the exit still needs one real overnight run on the Mac, after part 2.

## 7. Decisions

Accepted by Rohit on 2026-12-09 as recommended ("apply all"):

1.  **Feature split:** the seven features of section 4, plus S2 and D5. It mirrors M4 and keeps worker and UI apart so the worker can start before M4 lands. F16.2 was split into F16.2 and F16.2b later, and F17.1 into F17.1 and F17.1b (owner, 2026-12-16), which makes nine.
2.  **Stall watch and daily digest run in the worker** (engine tick and a daily timer, "Conductor · no agent"), not as Orca automations with Claude Haiku as drawn. No credits used, no R5 risk, deterministic text, and quiet hours apply in one place.
3.  **Where settings live:** agents, chains, the limit policy, capacity, quiet hours and notifications in the project's `factory.json` (one schema commit for all M5 keys); limit state machine-wide in `~/.orca-conductor/limits.json`. Items in flight and workstream caps count per project; an agent's At once counts across the Mac. Settings travel with the repo (settled decision), and a usage limit belongs to the account, not the project.
4.  **Lead or member out of credits:** a member is replaced as "ui 2" on the next model with its open tasks; a lead's stage restarts on the next model. Neither counts as a rework try, otherwise a limit eats the item's retry budget.
5.  **Role "Fallback model":** ship it as an optional override on top of the Settings chains. It is drawn and M4 hid it for F16.
6.  **"A line in the conductor chat":** there is no conductor chat in v1. Notifications are Orca notifications; the item is already in Approvals and Activity. D5 changes the design text in D5.
7.  **Digest delivery:** an Orca notification at 18:00 with the counts, plus an Activity row that opens the full digest grouped by project. Nothing written into the repo, the same rule as M4 decision 7 (no files in the repo).
8.  **Mac only:** Settings › "Capacity and hosts" becomes "Capacity", the Skills scan covers the Mac only, all Ubuntu text goes (M2 decision 2).
9.  **Ask the M2 to M4 plans for the small additions in section 5.3** through a plan correction with a separate review, rather than M5 reopening merged code. Those plans are merged now, so M5 carries what main lacks (section 5.3).
10. **Date:** no deadline (Rohit, 2026-12-16; replaces "Dec 23 stays"). Quality decides when a feature is done; due dates in this plan and the feature plans are void, and nothing is cut to meet one.
11. **Owner answers (Rohit, 2026-12-16):** (a) an item under "Hold the item for you" shows a quiet "Held for you" card with Retry on a model and Take over, no notification and no automatic resume (F16.2b); (b) queued items show in a "Waiting to start" list in the Workstreams tab (F17.1); (c) an agent whose skills cannot be read never stops a stage, it starts with the warning "could not check {agent}" (F19); (d) a stage whose skill no agent has escalates with its own code `skill-missing`, with Retry and Take over (F16.2 declares it, F19 raises it).
12. **Two pull requests (Rohit, 2026-12-16):** M5 ships in two parts.
    *   Part 1: S2, D5, F16.1, F16.2, F16.2b, F16.3, F17.1 and F19 tasks 1 to 4 and 7 to 10.
    *   Part 2: F17.1b, F17.2, the rest of F19 (tasks 5, 6 and 11 to 14) and F18.
    *   Rohit's daily use replaces the separate owner live-check gates. This overrides any such gate in a feature plan.
    *   Automatic member replacement stays off (`SWAP_STRATEGY` is `lead-reassign`) until a real limit case has worked.
    *   Known limitation left for part 2: when a model limit and an account limit overlap, the Settings screen can show a wrong reset time (`list()` in `src/worker/limits.ts`; display only).

No question waits for the owner here. F16.2 Q5 is answered (2026-12-16): an account limit skips every model of that account, a model limit only its model. Each feature plan raises its own.
