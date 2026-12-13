# Admin › Appearance

How Hex looks, for everyone. Every choice shows on the page as you make it, with your own data; **Save for everyone** keeps it, **Undo changes** drops what you haven't saved, and **Reset to defaults** goes back to Hex's own look. People can still choose light, dark or high contrast for themselves in **Preferences**; everything else follows this page.

## Look and brand
- **Name** and **line under the name**: shown at the top of the menu, on the sign-in page and in the browser tab.
- **Logo**: PNG, SVG, JPEG or WebP up to 280 KB, shown about 32 pixels high. Without one, Hex's layered mark is drawn in your colour.
- **Colours**: six schemes, or **Your colour** with a colour picker. Hex works out the lighter and darker shades.
- **Light or dark** for anyone who hasn't chosen, and **spacing** (comfortable or compact).
- **Logo colour** (for the Hex mark; an uploaded logo is shown as it is):
  - **Auto** (default): the mark keeps its own colours (the scheme's, or green on Hex and the classic schemes). Any part that would blend into the top bar is shifted lighter or darker, a step at a time, until it stands out by at least 3:1. The name is kept at 4.5:1 or more, and a soft halo sits behind the mark. This is why the mark turns dark on the bright green top bar of Hex in dark mode.
  - **Match the colour scheme**: a ramp of the scheme's accent, kept readable the same way.
  - **Always the original green**, also kept readable.
  - Each person can override it under **Preferences** (Logo: same as everyone, Auto, Match my scheme, Original green). The code is `fitLogo` in `web/src/look.js`.

## Estate map (top of Bedrock)
| Style | What it is |
| --- | --- |
| 3D blocks | Each database a block standing on a platform for where it runs; height shows size; pipelines arc between them |
| Network | Seen from above: a circle per database, sized by size, inside a box per place; pipelines as curved arrows |
| Tiles | A card per database, grouped by place, with status, size bar, table count and failing pipelines. No lines drawn |
| Table first | Opens on the sortable comparison table; the 3D map is one click away |

Also: **colour each database by** status, platform or where it runs; **background** dark or light; **labels** name and platform, name only, or only when selected; and whether pipelines show when the map opens.

## Table maps
| Style | What it is |
| --- | --- |
| Cards with columns | Each table with its key columns listed; choose how many (0 to 12) |
| Compact boxes | Name, rows, primary and foreign key counts only; best for databases with hundreds of tables |
| Relationship diagram | A circle per table sized by rows (number inside = columns), with the links between them |

**Links** can be straight or curved.

## Bedrock dashboard
Seven sections: estate map, figure tiles, needs attention, where things stand, open work by place, latest added, and a card for every page. Switch each on or off and move them up or down. **Figure tiles** as large cards or one slim strip; **charts** as bars or rings; **layout** in two columns (two short sections next to each other share a row) or one.

Stored in the `app_settings` table under the key `look`; read by `GET /api/look` (open before sign-in so the sign-in page carries the brand), changed by `PUT /api/admin/look` and reset by `DELETE /api/admin/look` (admins only, logged in Activity).

## Colour schemes
Admin › Appearance sets the scheme for everyone. Each person can choose their own in Preferences, or pick "Same as everyone".

**Futuristic** schemes have a near-black top bar and one neon accent, which also tints the Hex mark:

| Scheme | Accent | Feel |
|---|---|---|
| Hex (default) | #3EFD19 neon green | The Hex logo's own greens |
| Cyber | #00E5FF cyan | Cold and electric |
| Ultraviolet | #A66BFF violet | Deep space |
| Synthwave | #FF3DCB magenta | Retro-future night |
| Terminal | #FFB000 amber | Amber CRT phosphor |
| Plasma | #FF5A1F orange-red | Hot and urgent |
| Ion | #3D8BFF electric blue | Calm control room |
| Acid | #D4FF1F lime | Loud and sharp |
| Quantum | #1FFFC7 mint | Clean lab |
| Stealth | #E6E8EC white on black | Monochrome, no colour at all |

**Classic** schemes: Blueprint, Gold, Harbour, Graphite, Plum and Copper.

Text and link colours in every futuristic scheme were worked out to give at least 5:1 contrast on the light and dark backgrounds, and button text to give at least 4.5:1 on the accent. In dark mode, selected tabs and buttons fill with the accent. Alert colours (red, amber, green) are the same in every scheme, so a warning always looks like a warning. The schemes live in `web/src/styles.css` (`[data-scheme='…']`) and are listed in `SCHEMES` in `web/src/look.js`. The server accepts them in `server/src/modules/strata/look.js`.
