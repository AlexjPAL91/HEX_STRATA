# Hex by Strata

Live monitoring for every database in the estate, alongside the map of what runs where: Hex connects to each database with a read-only login, checks it on its own interval, keeps the readings, and opens an incident when something crosses an alert rule. Around that sits the estate itself: sizes, the pipelines between databases, backups and recovery, data quality and access, and a table-by-table map of each database. Hex has its own sign-in, people, roles and admin.

Built from Axis's Hex module (Node 22, Fastify 5, PostgreSQL 16, React 18 with Vite) and deployed the same way: GitHub → Render (Docker) → Neon.

## Monitoring

Hex monitors **PostgreSQL, SQL Server / Azure SQL, Oracle, MySQL / MariaDB, MongoDB and Snowflake**, directly or through a **Hex agent** (`agent/`) inside networks Hex can't reach, which also reads the server and the database logs. Around the checks:

- **Live monitoring** (cards, hexagons, fleet heatmap) with a hover panel per database, and each database's **Inteli-Board**: golden-signal charts, queries, sessions and locks, backups and replication, logs, and an *Items to check* list from everywhere Hex looks.
- **Find it:** incidents and problems with likely root cause, learned baselines, topology, search and logs, saved searches and log rules, new-error alerts, dashboards with a wall mode, a year of hourly history.
- **Fix it:** tuning (index advisor, plan changes, deadlocks, vacuum, waits per query), runbooks, fixes that a second DBA approves.
- **Run the estate:** planned maintenance and freezes, SLOs, business services and status pages, scheduled jobs, synthetic checks, **data freshness and volume**, versions and support dates, dependencies, auto-discovery, **expiry dates** for certificates, keys and passwords, and **features on and off** per tab, section and page for everyone, a role or one person; **the Keyring**: the SSH, PGP and certificate keys and API secrets each pipeline depends on, mapped along the pipelines, with server-key watching and a browser-only key generator.
- **Tell people:** alert routing by owner, **on call and escalation**, Teams, Slack, PagerDuty, webhooks, email, text, calls and mobile push, the weekly report.
- **Govern:** config drift, security signals, schema history, SOX and PCI compliance reports, cloud cost, team spaces.
- **Hex itself:** a health page and a heartbeat to an outside service, so someone hears if Hex stops.
- **Dex**, the assistant behind the silver hexagon, answers from live Hex data as the person asking; set `ANTHROPIC_API_KEY` to have Claude write its answers. Ctrl+K opens a command palette anywhere.

See [docs/MONITORING.md](docs/MONITORING.md) and [docs/API.md](docs/API.md).

## Getting around
- **Top bar:** the Hex logo (back to Bedrock, the home page), a tab for each **workspace** (Estate, Monitoring, Governance, Hex database, Admin), Ctrl+K, search, notifications and your menu (your settings, sign out).
- **Second row:** the pages of the current workspace on one line; the rest are under **More**.
- **Admin and Your settings** use a side bar instead: section icons that open the full list, with a pin to keep it open.
- **Alert levels:** each workspace tab shows its level with an icon, a colour and a count (red needs action, amber needs a look, green all clear, grey not set up), refreshed every 30 seconds.
- **Who sees what:** viewers don't see Hex database, DBAs see Admin's monitoring setup, and only admins see the rest of Admin.

## What's in it
- **Bedrock**: the home page. An estate map of every database in **Databases**, grouped by where it runs, coloured by status and sized by size, with pipelines between them, a details panel (backups, pipelines in and out, tables) and a comparison table. It grows as databases are added. Below it: figure tiles, what needs attention, where things stand, open work by place and the latest records.
- **Table map** for each database: schemas as areas, keys, foreign keys and lookups. Hex's own database is read live; other databases use a catalog a DBA loads by running the catalog query for PostgreSQL, SQL Server, Oracle, Snowflake, SAP HANA or MongoDB and uploading the result. Sample catalogs come with the sample estate.
- **Lists**: databases, pipelines, backups and recovery, data quality, access and masking, and data activity, each with record pages, comments, files, history, workflows, automations, reports and import.
- **Hex's own database**: health and growth, data checks, and every background job and structure change.
- **Admin**: users and invites, Microsoft sign-in, groups, roles (viewer, analyst, DBA), activity, reports and schedules, workflows, automations, import, and **Appearance**: brand, colours, and the style of the estate map, table maps and dashboard ([docs/APPEARANCE.md](docs/APPEARANCE.md)).

## Run it
- Online: [docs/DEPLOY-RENDER.md](docs/DEPLOY-RENDER.md). Own server or Docker Compose: [DEPLOY.md](DEPLOY.md).
- Locally: PostgreSQL 16, then `npm install`, `DATABASE_URL=… npm run seed`, `npm run dev`. Sign in as `alex.jackson@strata.example` with `Hex-demo-2026!`.
- Tests: `TEST_DATABASE_URL=postgres://…/strata_test npm test`.
- Offline demo: `node web/demo/capture.mjs http://localhost:8080` with the sample data loaded, then `npm run build:demo --workspace web` → `web/strata-demo.html`.

## Code
- `server/src/modules/generated/hex/spec.json`: the Hex lists and sample estate (the module's internal id is `hex`).
- `server/src/modules/strata/`: estate map (`estate.js`), sample catalogs, live catalog of its own database (`catalog.js`), health, checks and jobs (`index.js`), and appearance settings (`look.js`).
- `web/src/pages/strata/`: `Bedrock.jsx` (home), `Estate.jsx` (estate map styles), `Strata.jsx` (table map styles, health, checks, jobs), `Look.jsx` (Admin › Appearance). `web/src/look.js` applies the look.
- Architecture and API: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md).
