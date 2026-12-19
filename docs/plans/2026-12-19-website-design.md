# Conductor website: design

Status: approved by the owner on 2026-12-19. The build plan is [2026-12-19-website.md](./2026-12-19-website.md). It is built in one chat with the owner, not by a Conductor team.

Builds on [the website notes](./PostV1-Website.md) and the [mockup and design system](../designs/website/README.md).

## What and why

A public website that explains Conductor, shows it working and gets a visitor to a first installed workstream. It is built now, beside the v1.0 work, and goes public with v1.0.

It is for people who already run several coding agents in Orca and want planning, building and checking kept apart. Its main claim is that the plugin itself holds the work at every gate until the owner answers.

## Goals

1. A visitor understands the promise and the owner's role from the Start page alone.
2. A visitor can try the real board and sidebar with sample data, without installing anything.
3. A visitor can go from Install to a first item by following one page.
4. Building the site changes nothing for plugin users, and does not slow the v1.0 work.

## Non-goals

1. No blog, accounts, forms, analytics, CMS, database or server.
2. The README is not removed or shortened. (Changed by the owner on 2026-12-19: the site gets its own detailed Docs section, see "Pages and parts".)
3. No changes to the plugin's own screens or worker.
4. No building-site theme and no text taken from Topping Out.

## Settled already

1. Astro with static output, in `site/`, with its own `package.json` and lockfile.
2. Plain CSS from the design system's tokens. React only where a part is interactive enough to need it.
3. The Night line look: orange only for "your turn", dark first, light theme by button.
4. Eight reading pages: Start, Install, Workstreams, Teams, Gates and limits, Your repo, Commands, Questions. The live demo is a ninth page. A Docs section with ten detailed pages was added by the owner on 2026-12-19.

## What I checked

1. The live demo works without its local server. On December 19, 2026 the built board and sidebar pages were opened as plain files in Chromium. Board tabs Workstreams, Approvals, Runs and Settings and sidebar tabs Approvals, Inbox and Runs opened with no page errors and no network requests.
2. The server in `dev/demo.mjs` serves those files and runs the Node handlers behind Open Board, factory and Settings reviews and limit approvals. A static page has none of those. Ordinary approvals, and saving teams and presets, are answered inside the page by the sample data code (`dev/fake-orca.js`, `dev/fake-board-orca.js`). How the server-backed buttons behave without the server is untested.
3. Size after compression: the board is about 640 KB and the sidebar page with its sample data about 310 KB. A development-only test driver adds about 410 KB; leaving it out is untested.
4. The sample data is synthetic by default. `--real-runs` adds real local runs and must never be used for the site.
5. The repository is public and has no GitHub Pages site and no workflows yet.
6. Astro 7.5.2 is the current release and needs Node 22.23.4 or newer, which is higher than this repository's own 22.12 minimum.
7. Plugin installs take a fixed list of paths, and `site/` is not on it. The root type check does not include `site/`. The root `npm test` has no folder limit, so a Vitest file under `site/` would be picked up by it.
8. From December 30, 12:00 until the v1.0 release, only blocker fixes and a few named release files may merge to `main` ([M7F23.3](./M7F23.3-FixTriage.md), Requirement 15). `site/` is not among them.

## Ways to build the demo

1. Static copy of the real screens (recommended). A script in `site/` builds the pages from this repository's code and sample data. It stays true to the product. Buttons that need the worker must be handled.
2. Screenshots and a recorded clip. Smallest and safest, but a visitor cannot try anything and the pictures go stale.
3. A hosted copy of the demo server. Every button works, but it needs a server to run, pay for and protect.

## Design

### Pages and parts

1. One Astro layout holds the sidebar, theme button, search, footer and previous/next links. Each design system component becomes one Astro component.
2. Every page has a real address, such as `/install/`, so links, the back button and search engines work. The mockup's script is not reused.
3. Long text lives in Markdown. Workstream, team and command facts are checked against the repository's own files by a test, so a renamed command fails the site's checks.
4. The pages read without JavaScript. Scripts add the theme button, copy buttons, search, the night timeline controls and the demo.
5. Search uses a small index made at build time. No search service.
6. Fonts are served from the site instead of Google, so a visit contacts no other company.

7. Docs section, `/docs/`: getting started, daily procedures, workstreams, teams, plans, intake and routing, limits and alerts, command reference, project files and settings, troubleshooting. The text is written for the site from the README and the code, so two texts must stay in step; checks compare commands and settings with the code.

### Live demo

1. It sits on its own page, `/demo/`, linked from Start and the sidebar. That makes nine pages.
2. The page first shows a picture and an "Open the demo" button. The demo files load only after the click.
3. A visible line says it is the real interface with sample data, and that nothing is saved.
4. Looking around, changing tabs and opening the board from the sidebar work. Approving or sending back a sample card also works, because that is the site's main claim: the card leaves the list, and the page says it is a sample that resets on reload. A button that needs the demo server or a real Orca says "This works in the installed plugin" and never pretends to succeed.
5. Wide screens show the board beside the sidebar. Phones show one at a time.
6. The build script lives in `site/`. It reads `src/`, `dev/` and `tests/fixtures/`, where part of the sample data lives, and writes only inside `site/`. The existing harness script for the sidebar writes into `dev/`, so the site needs its own build path.

### Addresses and publishing

0. Changed by the owner on 2026-12-19: the site goes live at `conductor.zi0n.space` on the owner's own server, without waiting for v1.0 and without GitHub Pages. Where the points below differ, this one counts.

1. The site works both at `interstellar-code.github.io/orca-conductor/` and on its own domain. The address is one setting.
2. A GitHub workflow runs the site's checks on pull requests that touch `site/`, the screens the demo uses or their sample data in `dev/` and `tests/fixtures/`.
3. Publishing starts by hand only. After v1.0 the owner can allow it on every merge to `main`.
4. Turning on GitHub Pages, buying a domain and the first publish are the owner's steps.

### Real content for launch

1. Pictures come from the `v1-*.png` captures already planned in [M7F23.4](./M7F23.4-DocsAndCanvas.md). Until then the mockup's pictures stand in. No extra captures are asked for: the approval card is cropped from `v1-factory-approvals.png`, the route from `v1-factory-workstreams.png`, and the task board picture is replaced by `v1-run-report.png`. If a crop does not show what its caption says, the caption changes.
2. The front page's figures come from one real run in the v1.0 backlog week, picked by the owner. Until then the December 9 archive run stands in.
3. A launch check fails while any stand-in picture or figure remains.
4. The mockup's text is the starting text. Before launch, one pass compares every statement with the final v1.0 README, including limits, defaults and platform support, and the owner reads the result. One known error to fix: the mockup calls its sample settings file the one Conductor uses on itself, but that file also has an `e2e` command.

## Order of work

1. Now: site base, components, pages, demo and checks, on a separate branch and worktree.
2. Merge to `main` while unpublished, before the December 30 freeze. If it is not ready by then, it waits on its branch until the release is out. The freeze rules do not change for the website.
3. Right after the v1.0 release: merge the real captures, figures and text check, run the launch check, then the owner publishes.
4. After launch, as a separate job outside this build plan: add a cleaned copy to the owner's private boilerplate catalog as a new theme, for reuse in other projects. Leave out the Conductor text, logo, pictures and demo. To keep that easy, the site holds its name, links and menu in one settings file and its colours in one tokens file.

## How it is checked

1. `astro check`, a build at both addresses, and a test that every internal link and anchor resolves.
2. Browser tests at 1360, 820 and 390 pixels in both themes: no sideways scrolling, keyboard use, search, copy, timeline, demo.
3. An automated accessibility check on every page.
4. A search of the built files for personal paths, email addresses and real run data.
5. Plugin checks still pass, and the plugin's install file list is unchanged.

## Boilerplate

Reuse parts of the owner's Astro boilerplate, not the whole: one theme of the private boilerplate repository (not named here, because this repository is public). It is static Astro 7 with plain CSS, the same approach as this design. Most of its files are another product's content that would have to be removed.

1. Copy and adapt: the site address and sub-path settings (`astro.config.mjs`, `src/lib/url.ts`), the base layout, the theme button, search (Pagefind, an index made at build time) and the 404, robots and sitemap pages.
2. Take from our own design system instead: colours, type, the sidebar and every other component.
3. Not in the boilerplate, so built new: copy buttons, the night timeline, the demo, the link and browser tests, and the GitHub workflow. The boilerplate's workflow uses a private runner and must not be copied into a public repository.
4. Fonts: the boilerplate has no Archivo. Archivo and JetBrains Mono files are added with their licence texts.
5. The boilerplate has no licence and is private, while this repository is public. On 2026-12-19 the owner, who holds the rights, allowed the parts listed in point 1 to be copied here under this repository's MIT licence.
6. Nothing that names the other product, its private repositories or its logo is copied. A check searches the sources and the built site for those names.

Whether the theme builds today is untested.

## Left to the builder

File names inside `site/`, the search code, the test layout, and which parts need React, if any.

## Decided by the owner on 2026-12-19

1. Address: start on the free GitHub address and add a domain later.
2. The demo is its own ninth page.
3. The boilerplate parts listed above are copied into this public repository under its MIT licence.
