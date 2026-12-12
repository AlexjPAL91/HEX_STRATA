# Workflows: statuses, routing and forms

**Admin › Workflows** lists every table with a status, from every area and module. Pick one and press **Add a workflow**. The first draft uses the statuses already in the table, with every move allowed, so nothing changes until you tighten it.

## Statuses
Name, colour, which one new records start in, and which ones count as finished. **When a record arrives here** can:
- **Assign it**: set a column (for example *Assigned to*) to a person, a group, everyone in the area, or the person named in another column.
- **Notify** someone, with a message that can include `{{column}}` values.

## Moves and routing
Each move is a button on the record page (and in Rover). For each one, choose:
- **From** which statuses (or any status), and **to** which one.
- **Who can do it**: the module's roles. Leave all unticked to let anyone who can change records do it.
- **Needs a comment**, and **must be filled in** fields, which people are asked for when they press the button.
- **Needs approval first**: routes the move to a person, a group, everyone in the area, or the person named in the record. It goes to Core › Approvals; the record waits, and moves when approved. A rejection tells the person who asked, with the reason.

The **Map** tab shows every move as a grid, so gaps are easy to spot.

Once a table has a workflow, its status only changes through these moves, on the record page, in Rover, or by approval. Editing or importing can't set it directly, and new rows start in the start status. Automations still see every move as a status change.

## Intake forms
Turn on **People can add records with a form**, choose the questions (any of the table's columns, in your own words, with help text and required ones), and who can use it: people with the area, or **everyone at the company** (useful for IT requests, breakdown reports or visitor pre-registration). Forms appear in **Core › Forms** and as **Fill in the form** on the table page.
