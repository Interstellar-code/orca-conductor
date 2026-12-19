# Launching and renewing the site

Two lists. The first puts the site live now; the second renews its pictures, figures and text when v1.0 is released. Nothing here names a server: the publish target and the private names stay in the owner's shell, never in the repository.

## 1. Going live now

The site may go live before v1.0, because its pages say what the sample pictures and the December 9 figures are. Publishing does not need a merge to `main`. The merge keeps its own rule (before December 30, 12:00, or after the release).

1. Create the subdomain `conductor.zi0n.space` on the web server. Its document root is a folder named `public_html`, and the path of the folder ends in `/public_html/`. (Owner)
2. Commit everything on the branch and confirm that `git status --short` prints nothing. The publish script refuses a dirty tree.
3. In the shell that will publish, set two variables. They are never written to a file in the repository.
   1. `SITE_PRIVATE_NAMES`: the private names joined by `|`, from `.claude/website-private.md`.
   2. `SITE_PUBLISH_TARGETS`: one rsync target, such as `host:/path/to/conductor.zi0n.space/public_html/`. Add more targets after commas for more servers. The script stops when a path does not end in `/conductor.zi0n.space/public_html/`, because `--delete` removes everything else in that folder except `.well-known/` and `cgi-bin/`.
4. In `site/`, run the checks without copying anything: `npm run publish:site -- --check-only`. It runs the type check, a fresh build with the default address, the static and browser tests and the launch check, then stops.
5. Try the copy without writing: `npm run publish:site -- --dry-run`. It lists what rsync would change. Stop if a `*deleting` line names a file you do not expect.
6. Publish: `npm run publish:site`.
7. Live test, on the real address, with nothing cached:
   1. Open every page in both themes and at phone width, and a missing address such as `/nope/` (the 404 page).
   2. Demo: press "Open the demo", approve a card, send one back with a note, undo each, open the board from the sidebar, and press one button that saves (it must say "This works in the installed plugin").
   3. Search: press `/`, type `intake add`, and open a result.
   4. The browser's network view shows no request to another host.
   5. The response headers show `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, no cache for HTML and a long cache for files under `/_astro/` and `/fonts/` (this proves that `.htaccess` is read).
   6. `/sitemap.xml` and `/robots.txt` name the live address.
8. Copy to the fallback server: add its target to `SITE_PUBLISH_TARGETS` (after a comma) and run step 6 again, or publish to it alone. If it has its own address, repeat the live test there.

## 2. Renewing pictures, figures and text at v1.0

Do this after the v1.0 release, then publish again with steps 2 to 8 of the first list. `npm run launch-check` in `site/` lists the items.

1. Replace each item of `src/data/launch.json` and set it to `final`:
   1. The approval card is cropped from `v1-factory-approvals.png`, the route from `v1-factory-workstreams.png`, the task board picture is replaced by `v1-run-report.png`, the sidebar pictures by `v1-sidebar-approvals.png`, and the workstream drawing by `v1-factory-workstreams.png`. If a crop does not show what its caption says, change the caption.
   2. Replace the figures of "What one real run handed over" with those of one real run of the v1.0 backlog week, picked by the owner, and check that its details may be public.
2. Compare every statement of the pages and the Docs section with the v1.0 README, including limits, defaults and platform support. Run `npm run test:static`: it compares the teams, commands, routes, settings and the minimum Orca version with the plugin's code.
3. The owner reads all pages.
4. `npm run launch-check` passes: it exits 0 and prints that every item is final.
5. Publish again (first list, steps 2 to 8).
6. Later, as a separate job outside this repository, a cleaned copy of the site becomes a theme in the owner's private template catalog.
