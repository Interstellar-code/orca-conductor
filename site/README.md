# Conductor website

The static website of Conductor, built with Astro. It lives in this folder, has its own `package.json` and its own lockfile, and is never part of the plugin install: it must never be listed in `INSTALL_PATHS` of `scripts/publish-install.mjs`.

It has nine pages (Start, Install, Demo, Workstreams, Teams, Gates and limits, Your repo, Commands, Questions), a Docs section with an index and ten detailed pages under `/docs/`, and a 404 page. The Demo page runs the plugin's real sidebar and Factory Board with sample data. Nothing in a visit contacts another host: no analytics, no forms, no cookies, no server.

## Needs

Node 22.23.4 or newer, or Node 24. The demo is built from the plugin's own sources, so run `npm ci` in the repository root first. The first browser test run also needs the browser: `npx playwright install chromium`.

## Commands

Run them in this folder (`site/`).

```sh
npm ci
npm run check
npm run build
npm run test:static
npm run test:ui
npm run launch-check
npm run dev
npm run preview
```

1. `npm ci` installs the site's packages from `package-lock.json`.
2. `npm run check` is Astro's type check of the pages, scripts and tests. It must report 0 errors.
3. `npm run build` builds the demo screens, then the pages, then the search index (Pagefind), and writes everything to `dist/`. It can be run again at any time; it replaces `dist/`.
4. `npm run test:static` runs `tests/*.check.mjs` with `node --test` against the plugin's sources and the build: the facts on the pages (teams, commands, routes, settings, minimum Orca version), every link and file in `dist/`, privacy (no home path, email address or private name) and the launch list. Run it after `npm run build`. Set `SITE_PRIVATE_NAMES` to the private names joined by `|` (they are listed in `.claude/website-private.md`, which Git ignores); without it that one rule is reported as not checked.
5. `npm run test:ui` runs the Playwright tests `tests/*.pw.ts` in Chromium against `dist/` (it starts its own preview on port 47841): every page in both themes at 1360, 820 and 390 pixels, with and without JavaScript, plus the shell, the night timeline and the demo. Run it after `npm run build`.
6. `npm run launch-check` lists the pictures and figures that are still stand-ins (`src/data/launch.json`). It exits 1 while one remains; that is expected until v1.0 and does not block a publish.
7. `npm run dev` starts Astro's development server at http://localhost:4321/. The demo files must have been built once with `npm run demo:build`. It keeps running in the background; stop it with `npx astro dev stop`.
8. `npm run preview` serves `dist/` at http://localhost:4321/. Add `-- --port 47900` to change the port, and `-- --ignore-lock` when another preview of this folder is already running. A preview started without `--ignore-lock` is stopped with `npx astro preview stop`.

The root commands (`npm run typecheck`, `npm test`, `npm run build` in the repository root) never touch this folder: the plugin's tests only pick up `*.test.ts`, and the site's tests are named `*.check.mjs` and `*.pw.ts`.

Publishing is a separate, manual step: see [LAUNCH.md](./LAUNCH.md).

## The address

Two environment variables set the address at build time:

| Variable | Default | Meaning |
| --- | --- | --- |
| `SITE_URL` | `https://conductor.zi0n.space` | Origin used for the canonical links, the sitemap and `robots.txt` |
| `BASE_PATH` | `/` | Folder the site is served from; it must start and end with `/` |

Every internal link and file goes through `withBase()` (`src/lib/url.ts`). To prove that, build once under another address and run the static checks with the same base:

```sh
SITE_URL=https://example.com BASE_PATH=/sub/ npm run build
BASE_PATH=/sub/ npm run test:static
```

Run `npm run build` again afterwards, without the variables, to get the default build back. The browser tests take `BASE_PATH` too.

## How the demo is built

`npm run build` first runs `npm run demo:build` (`scripts/build-demo.mjs`). It reads the plugin's own `src/`, `dev/`, `dist/panel.html` and `tests/fixtures/` and writes only inside `site/`: the finished pages go to `public/demo-app/` (not tracked) and Astro copies them into `dist/demo-app/`. They are the sidebar (`panel.html`) and the Factory Board (`board.html`) with a fake `window.orca` and the sample data of `dev/make-fixtures.ts`. Real run data is never used.

A guard (`src/demo/guard.mjs`) is built into each page after the fake and before the screen's own code. It answers only the requests on the allowlist in `src/demo/policy.mjs` (reads, view choices, and the approve, send back and undo of sample cards); every other request, including saving, opening, launching and rescanning, answers "This works in the installed plugin". A new plugin request is refused until someone reads what it does and adds it to the list, with its test in `tests/demo-policy.check.mjs`. `src/demo/host.mjs` runs the two screens in frames on the Demo page and shows the messages. The files load only after a click on "Open the demo".

When the plugin's sample data or screens change, the demo changes with them. A red site check never blocks a plugin pull request (see the top of `.github/workflows/site-check.yml`).

## Add a page

1. Write the text in `src/content/pages/<name>.md` (front matter: `title`, `crumb`, `description`, `lead`), or for a docs page in `src/content/docs/<name>.md` (front matter: `title`, `description`, `lead`, `order`). Docs pages need no other file: `/docs/<name>/` is built, listed in the docs index, the menu of the docs section, the sitemap and the search.
2. For a page outside Docs, add `src/pages/<name>.astro` that renders `PageLayout` (`src/layouts/PageLayout.astro`), and add its entry (label, path with a trailing slash, icon name) to `menu` in `src/site.config.ts`. The sidebar numbers pages in menu order. Use the components of `src/components/` and the colours, type and spacing of `src/styles/tokens.css`.
3. Write internal links from the site root (`/install/`) and pass them through `withBase()` in `.astro` files; in Markdown the build adds the base path.
4. Add the page to `PAGES` in `tests/links.check.mjs` and `tests/pages.pw.ts`, so that it is built, linked, listed in the sitemap and tested at three widths in both themes.
5. A new picture goes in `src/assets/` and on the list in `src/data/launch.json` (`stand-in` until it is the final one); `npm run launch-check` fails when a picture of a page is missing from the list.
6. Facts that the checks compare with the plugin (teams, commands, routes, the settings sample, the minimum Orca version) live in `src/data/facts.ts` and the docs. Words follow the "Words" rules of `docs/designs/website/design-system/README.md`.
