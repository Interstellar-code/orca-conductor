# Conductor website design system

Conductor is a software factory inside Orca: teams of coding agents do the work, and the owner decides. The website is calm, exact and a little nocturnal, like a control room on a night shift. Everything stays quiet so that one colour can say "your turn".

## The one rule

Orange means your turn. Use `signal` and `signal-text` only for a decision that waits for the owner, and for the one main button on a screen. Links, the open page, numbers, code and decoration stay in `ink` and `muted`. A link may turn `signal-text` while the pointer is on it.

## Colour

- Put the page on `page`, and all content on one `sheet`. Step up once with `raised` for the open menu row, stage cards and the closing section.
- Set text in `ink` or `muted`. Both read on `page`, `sheet` and `raised` in both themes.
- Divide with `line`. Give buttons and inputs `control-line`, which is strong enough to find a control by.
- On a `signal` fill, set text in `on-signal`. For orange text, borders and lines use `signal-text`, which is darker in the light theme.
- Dark is the first theme. Offer the light theme with a button in the sidebar.
- Use no gradients, glows or shadows. Depth comes from `page`, `sheet` and `raised`.

## Type

- Archivo carries everything. Set headings and figures at `font-stretch: 75%` and weight 600: `display`, `heading`, `title`, `figure`. The classes `cd-display`, `cd-heading`, `cd-title` and `cd-figure` include the narrow width; the type tokens alone do not.
- Set text at normal width: `lead`, `body`, `label`, `small`, `meta`.
- Use JetBrains Mono in `code` for commands, files, times and team names only.
- Both fonts load from Google Fonts: Archivo with its width axis 75 to 100, and JetBrains Mono 400 and 600.
- Align text left. Keep lines under about 720px.

## Space and shape

- Keep every gap on the spacing tokens, all multiples of 4.
- A page is one sheet up to 1120px wide, cut into sections by `line`. Section padding is `space-40`, less on phones.
- The sidebar is 262px wide and closes behind a Menu button below 900px.
- Controls use `radius-control`. Sheets, cells, cards, code and pictures keep square corners.

## Words

- Write headlines as plain statements without a full stop: "Leave the work running, keep the final say".
- Use sentence case. Say "you" for the owner and "Conductor" or "the plugin" for the product.
- Name real things: "QA is finished and the factory stops here", not "seamless automation".
- Say when a picture shows sample data and when an example uses made-up times. Give a source for every figure.
- Use no exclamation marks and no emoji.

## Pictures and icons

- Show the real product in close-ups a visitor can read, with whole edges. The frame stays dark in both themes.
- The night timeline is the signature picture. Use it once, on Start.
- Icons are 18px line icons with a 1.5 stroke, round ends, in `muted`, or `ink` for the open page. Use them in the menu only.
- Use the logo file as it is. Its gold belongs to the logo and is not a colour of the site.

## Motion and access

- Change colours in 150ms and chart opacity in 350ms, both with `cubic-bezier(.22, 1, .36, 1)`. Nothing moves by itself.
- With Reduce Motion on, remove transitions and show the last step of the night.
- The focus ring is 2px solid `ink` with a 2px gap.
- Say every state in words. Colour only supports them.

## Building with it

Put `class="cd"` on the root, load the tokens and `components/bundle.css`, and copy the markup from a component's preview. Components are plain HTML and CSS, so they work in Astro without a framework.
