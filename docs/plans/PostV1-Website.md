# Conductor website (notes, parked until v1.0)

Status: parked by the owner on 2026-12-19. These are notes, not a `conductor-plan v1` plan: do not build from this file. Write and review a plan first.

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

## Open decisions

1. Domain name.
2. Hosting: GitHub Pages (suggested) or another host.
3. Whether the live demo can run without its local server.
4. Which real factory run supplies the front page's results, and whether its details may be public.
