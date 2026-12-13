# Hex by Strata

Live monitoring for every database in the estate, alongside the map of what runs where: Hex connects to each database with a read-only login, checks it on its own interval, keeps the readings, and opens an incident when something crosses an alert rule. Around that sits the estate itself: sizes, the pipelines between databases, backups and recovery, data quality and access, and a table-by-table map of each database. Hex has its own sign-in, people, roles and admin.

Built from Axis's Hex module (Node 22, Fastify 5, PostgreSQL 16, React 18 with Vite) and deployed the same way: GitHub → Render (Docker) → Neon.

## Monitoring

PostgreSQL is monitored today, directly or through a **Hex agent** (`agent/`) that also reads the server and the database logs. **Dex**, the assistant behind the silver hexagon, answers questions about the databases from live Hex data; set `ANTHROPIC_API_KEY` to have Claude write its answers. Also built: dashboards with a wall mode, a year of hourly history, config drift, security signals, tuning (index advisor, plan changes, deadlocks, vacuum and bloat, waits per query), runbooks, fixes that need a second person's approval, alert routing by owner, Dex's daily digest and incident write-ups, and Dex in Teams and Slack. SQL Server, Oracle, MySQL, MongoDB and Snowflake come next. See [docs/MONITORING.md](docs/MONITORING.md).

## Getting around
All the navigation runs across the top, with no sidebar.
- **Top bar:** the Hex logo (back to Bedrock, the home page), a tab for each **workspace** (Estate, Monitoring, Governance, Hex database, Admin), search, notifications and your menu (Preferences, Sign out).
- **Second row:** the pages of the current workspace.
- **Alert levels:** each workspace tab shows its level with an icon, a colour and a count. Red is needs action, amber is needs a look, green is all clear and grey is not set up. A coloured bar runs along the top of each tab. They refresh every 30 seconds and on every page change.
- **Who sees what:** viewers don't see Hex database (its pages are for analysts and DBAs), and only admins see Admin.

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
