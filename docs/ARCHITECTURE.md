# Architecture

Hex is a single Node.js service (Fastify 5) with PostgreSQL 16, serving a React 18 single-page app from the same origin. It shares its platform with Axis: sign-in, sessions, people and roles, activity, notifications, reports, import, workflows and automations.

## Requests
1. `loadSession` reads the session cookie and attaches `req.user`.
2. Everything under `/api` except sign-in, health and `GET /api/look` needs a signed-in person and, for changes, the `x-hex-csrf: 1` header.
3. Hex's routes check the person's Hex role; Admin routes need `is_admin`.
4. Errors come back as `{ error, details }` with a matching status; unexpected errors are logged and returned as 500 without internals.

## Areas and roles
`server/src/modules/registry.js` lists three modules:
- **Hex** (internal id `hex`, built from `modules/generated/hex/spec.json` by `generated/factory.js`, then extended by `modules/strata/`). Roles: viewer, analyst, DBA, kept in `user_access`. Admins are DBAs automatically.
- **Admin**: users, groups, Microsoft sign-in, activity, Appearance, roles, reporting, workflows, automations, import.
- **Core**, hidden: no pages of its own; its tables and routes carry notifications, approvals for workflow moves and preferences.

`GET /api/me` returns the areas the person can open with their menus; the web app builds its navigation from it.

## Estate map
`modules/strata/estate.js` builds `GET /api/strata/estate` from the Databases, Pipelines and Backups lists: each database row becomes a block with a zone from its Where text, a size parsed for its height and a tone from its status; pipelines join the databases their names point at ("A → B", "A ↔ B"), and ends that match no database are shown as outside systems. Adding a row on the Databases page adds it to the map.

## Table maps
`GET /api/strata/map?db=NAME`. Hex's own database (the estate row whose name starts with "Hex") is read live from PostgreSQL's catalog (`catalog.js`) and needs analyst or DBA. Other databases use `strata_catalogs`, filled by a DBA uploading the result of the catalog query for the platform (`GET /api/strata/catalog-queries`, `POST /api/strata/estate/catalog`), or the sample catalogs in `sample-catalogs.js`.

## Appearance
`modules/strata/look.js` keeps one JSON value in `app_settings` (key `look`): brand, estate map, table maps and dashboard. The web app loads it before sign-in (`web/src/look.js` → `applyTheme`), and the pages read it with `useLook()`. Each person's own light/dark and colour choice in Preferences wins over the default. See [APPEARANCE.md](APPEARANCE.md).

## Monitoring
Code in `server/src/monitor/`, mounted by `routes.js`. Migrations `modules/generated/hex/migrations/002…013`.

- **Collectors** (`collectors/<engine>.js`, shared helpers in `common.js`): one per engine with the same shape (`connect`, `collect`). `extras.js` adds jobs, structure (hourly) and expiry dates; `synthetic.js` runs read-only checks; `discover.js` probes ports. The agent (`agent/`) carries byte-for-byte copies; a test fails if they drift.
- **Scheduler** (`server/src/index.js`): a 15-second monitoring beat (`tick` in `monitor/index.js`: maintenance, synthetic and data checks, held alerts, escalation, then due databases four at a time), a 60-second report beat for hourly and daily jobs, and a separate 60-second heartbeat timer. Jobs are recorded in `jobs` and `job_runs`.
- **Recording a check** (`record` in `monitor/index.js`): readings to `mon_points` (14 days by default, hourly roll-ups for a year), snapshots to `mon_snapshots`, then governance (drift, security), ops (log patterns, jobs, schema diff, expiry dates), SLO counts, then `evaluate`, which opens, updates and clears incidents against `mon_rules` (threshold, baseline and log rules), applies maintenance workflows and dependency holds, groups problems and sends alerts (`notify.js`, `channels.js`).
- **Agents** (`agents.js`): call out only, `Authorization: Bearer hexa_…` (SHA-256 stored); `/api/agent/hello|report|host|logs|synthetics|discovery|fixes`.
- **Secrets** (`secrets.js`): database passwords, channel keys, cloud accounts and the heartbeat address are sealed with AES-256-GCM under `MONITOR_KEY`, never sent back.
- **Scope**: `spaces.js` limits every list and page to a person's team space, and to their own team when an admin restricts it.
- **Dex** (`server/src/dex/`): tools that call Hex's own API as the person asking (`app.inject` with their cookie); built-in answers, or Claude when `ANTHROPIC_API_KEY` is set.
- **Samples** (`sample*.js`): eight databases with history, a live simulator and a GTP story, loaded and removed as a set.

- **Keyring** (`server/src/monitor/keyring.js`, `web/src/pages/hex/Keyring.jsx`): `mon_keys` and `mon_key_events` (migration 014). Public keys are read with `ssh2`-compatible parsing (SSH), `openpgp` (PGP) and Node's `X509Certificate`; private keys are refused before parsing. A key's next due date is mirrored into `mon_expiries` with source `keyring`. Server host keys are fetched with `ssh2` (Hex: the hourly *Server key checks* job; agents: `/api/agent/hostkeys`). The generator runs in the browser with WebCrypto (SSH) and a lazily loaded `openpgp` chunk (PGP); nothing private reaches the server.

## Database
Platform migrations in `server/migrations/` (001 to 008), then each module's own (`core`, `hex`). They run on start-up and only ever add.

## Web
`web/src/App.jsx` (shell, sign-in, routes), `web/src/pages/strata/` (Bedrock, estate map, table map, health, checks, jobs, Appearance), `web/src/pages/admin/` (admin pages), `web/src/pages/DatasetPage.jsx` and `RecordPage.jsx` (every list and record). The offline demo (`npm run build:demo`) swaps the API for a captured snapshot (`web/src/demo/`).
