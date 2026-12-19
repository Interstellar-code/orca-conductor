# Conductor website (notes)

Status: in progress since 2026-12-19. By Decision 00 of the plan it goes live at https://conductor.zi0n.space/ once it is built, tested, reviewed and approved by the owner, without waiting for v1.0. These are the early notes; build from the [plan](./2026-12-19-website.md) and the [design](./2026-12-19-website-design.md), which also settle the open decisions below.

## Model

[Topping Out](https://toppingout.dev) ([source](https://github.com/kaithoughtarchitect/toppingout), MIT, read at commit `a018c48`). It is a spec-driven software factory for coding agents that uses Orca for unattended runs, so it is also a direct competitor.

## What to borrow

1. Front page order: one promise, an animated example night (22:00 to 07:00), the results of one real job, then the install step.
2. Reference pages: every step with who does it and what comes out ("Order of works"), and every file added with who writes it ("Your repo").
3. Objections: "But why not just...?", nine doubts, each with a short answer and its source.
4. Build: one script (`scripts/build_site.py`) generates static pages into `docs/`, served by GitHub Pages on its own domain.

Do not copy the building-site theme, the text, or the size (12 main sheets plus a page for every skill and agent).

## What Conductor should lead with

1. Enforcement. Topping Out says of its merge approval: "This is a rule the agents follow, not a technical lock." In Conductor the plugin itself holds the owner gates and limits.
2. A live demo. Their example board uses made-up data in their real renderer. `npm run demo` already shows Conductor's real sidebar and Factory Board with sample data. It needs a local server today; running it as a static page is untested.

## Proposed first version

1. Pages: Home, How it works (a workstream, step by step), Your repo (`.conductor/`, file by file), Live demo, Install.
2. Location: a `site/` folder in this repository. It stays out of `INSTALL_PATHS`, so plugin installs do not download it.
3. Order: a home page mockup for the owner's approval, then a reviewed plan, then build and publish with v1.0.

## Stack and location

1. Stack: Astro (Markdown and components built into plain HTML), React only for interactive parts such as the live demo, and plain CSS with the design system's tokens. No database, server or CMS.
2. Same repository, in `site/`, with its own `package.json` so Astro never becomes a plugin dependency. Reasons:
   - Orca installs from the `install` branch, which holds only `INSTALL_PATHS`, so plugin users do not download the site.
   - The demo is built from this repository's real screens and sample data; a separate repository would need copies that go stale.
   - The repository is public, so GitHub Pages can host it.
3. Publishing: a script run by hand, `site/scripts/publish.mjs` (Decision 00 of the plan), that checks, builds and copies `site/dist/` to the owner's server. A GitHub workflow, `site-check.yml`, only checks pull requests that touch `site/` or the files the demo reads.
4. Move to a separate repository only if the site covers several products or needs editors without access to the plugin code.

## Design

The draft mockup (Night line) and its design system are in [`docs/designs/website/`](../designs/website/README.md). Build the Astro site from them.

## Open decisions

1. Domain name: settled, `conductor.zi0n.space` (Decision 00).
2. Hosting: settled, the owner's own server, not GitHub Pages (Decision 00).
3. Whether the live demo can run without its local server: settled, it is a static copy of the real screens with a guard (`site/src/demo/`).
4. Which real factory run supplies the front page's results, and whether its details may be public: open for v1.0; the pages now show the December 9 run and say so (`site/LAUNCH.md`).
