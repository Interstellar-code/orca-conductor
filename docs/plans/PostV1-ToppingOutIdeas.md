# Ideas from Topping Out (notes, parked until v1.0)

Status: parked by the owner on 2026-12-19. These are notes, not a `conductor-plan v1` plan: do not build from this file. Write and review a plan first.

## Source

[Topping Out](https://toppingout.dev) ([source](https://github.com/kaithoughtarchitect/toppingout), MIT, read at commit `a018c48`). Any adapted text needs its licence notice. The website side is in [PostV1-Website.md](./PostV1-Website.md).

Basis: reading their source and searching ours. None of their tools were run.

## Ideas, in suggested order

1. **Loose-ends check.** A read-only reviewer that reads the rest of the repository for what a change missed: untouched copies of the same rule, duplicate functions, missing companion pieces and weakened tests. Theirs: `agents/lens-loose-ends.md` and the script `skills/f-inspect/loose-ends/loose-ends.mjs`. Possible place: a role in the `spec-review` team of [PostV1-SpecDrivenWorkstream.md](./PostV1-SpecDrivenWorkstream.md), whose planned roles do not cover it.
2. **Before-and-after tests.** Run the same tests on the base and on the final commit, then label each failure as introduced, inherited or environment. Theirs: "Base-vs-head" in `METHOD.md`. Today the Development workstream's "Tests pass?" block follows the command's exit code only, so a failure that was there before can send work back to Build.
3. **Lessons that carry over.** Short cards with evidence, written when an item closes and loaded when related work starts. A card never overrides a rule, and turning one into a rule needs the owner's word. Theirs: `foreman/logbook/README.md`, `skills/f-signoff`. The spec-driven plan leaves its retrospective step until after the pilot.
4. **Whole-codebase audit.** At one pinned commit, finders report defects with file, line and quote; a different model family then tries to disprove each serious one, and a refutation needs a cited defence. What the owner keeps becomes factory items. Theirs: `skills/f-audit`, `agents/audit-finder.md`, `agents/audit-refuter.md`. Possible place: its own workstream, started only by the owner.
5. **Needs check before unattended work.** Before an item starts, confirm the logins, tools and owner presence it needs, and name what is missing without printing values. Theirs: the pre-flight in `skills/f-night-shift`.

## Not taken

1. Already in Conductor or the spec-driven plan: the board, owner gates, quiet hours, stall watch, usage-limit handling, a written spec, separate reviewers, checked findings and coverage of every requirement.
2. Not wanted: the voice add-on, the Deep Agents add-on, cloud test runs and the large set of paper records.

## Open decisions

1. Which ideas to plan first after v1.0.
2. Whether the loose-ends check joins the spec-driven pilot. Adding it changes that plan, which then needs a new review.
3. Where lesson cards live: in the repository or in Conductor's own state folder.
