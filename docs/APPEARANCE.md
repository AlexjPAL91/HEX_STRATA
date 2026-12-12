# Admin › Appearance

How Strata looks, for everyone. Every choice shows on the page as you make it, with your own data; **Save for everyone** keeps it, **Undo changes** drops what you haven't saved, and **Reset to defaults** goes back to Strata's own look. People can still choose light, dark or high contrast for themselves in **Preferences**; everything else follows this page.

## Look and brand
- **Name** and **line under the name**: shown at the top of the menu, on the sign-in page and in the browser tab.
- **Logo**: PNG, SVG, JPEG or WebP up to 280 KB, shown about 32 pixels high. Without one, Strata's layered mark is drawn in your colour.
- **Colours**: six schemes, or **Your colour** with a colour picker. Strata works out the lighter and darker shades.
- **Light or dark** for anyone who hasn't chosen, and **spacing** (comfortable or compact).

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
