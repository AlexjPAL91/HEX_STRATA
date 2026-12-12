# Architecture

Strata is a single Node.js service (Fastify 5) with PostgreSQL 16, serving a React 18 single-page app from the same origin. It shares its platform with Axis: sign-in, sessions, people and roles, activity, notifications, reports, import, workflows and automations.

## Requests
1. `loadSession` reads the session cookie and attaches `req.user`.
2. Everything under `/api` except sign-in, health and `GET /api/look` needs a signed-in person and, for changes, the `x-axis-csrf: 1` header.
3. Strata's routes check the person's Strata role; Admin routes need `is_admin`.
4. Errors come back as `{ error, details }` with a matching status; unexpected errors are logged and returned as 500 without internals.

## Areas and roles
`server/src/modules/registry.js` lists three modules:
- **Strata** (internal id `paldb`, built from `modules/generated/paldb/spec.json` by `generated/factory.js`, then extended by `modules/strata/`). Roles: viewer, analyst, DBA, kept in `user_access`. Admins are DBAs automatically.
- **Admin**: users, groups, Microsoft sign-in, activity, Appearance, roles, reporting, workflows, automations, import.
- **Core**, hidden: no pages of its own; its tables and routes carry notifications, approvals for workflow moves and preferences.

`GET /api/me` returns the areas the person can open with their menus; the web app builds its navigation from it.

## Estate map
`modules/strata/estate.js` builds `GET /api/strata/estate` from the Databases, Pipelines and Backups lists: each database row becomes a block with a zone from its Where text, a size parsed for its height and a tone from its status; pipelines join the databases their names point at ("A → B", "A ↔ B"), and ends that match no database are shown as outside systems. Adding a row on the Databases page adds it to the map.

## Table maps
`GET /api/strata/map?db=NAME`. Strata's own database (the estate row whose name starts with "Strata") is read live from PostgreSQL's catalog (`catalog.js`) and needs analyst or DBA. Other databases use `strata_catalogs`, filled by a DBA uploading the result of the catalog query for the platform (`GET /api/strata/catalog-queries`, `POST /api/strata/estate/catalog`), or the sample catalogs in `sample-catalogs.js`.

## Appearance
`modules/strata/look.js` keeps one JSON value in `app_settings` (key `look`): brand, estate map, table maps and dashboard. The web app loads it before sign-in (`web/src/look.js` → `applyTheme`), and the pages read it with `useLook()`. Each person's own light/dark and colour choice in Preferences wins over the default. See [APPEARANCE.md](APPEARANCE.md).

## Database
Platform migrations in `server/migrations/` (001 to 008), then each module's own (`core`, `paldb`). They run on start-up and only ever add.

## Web
`web/src/App.jsx` (shell, sign-in, routes), `web/src/pages/strata/` (Bedrock, estate map, table map, health, checks, jobs, Appearance), `web/src/pages/admin/` (admin pages), `web/src/pages/DatasetPage.jsx` and `RecordPage.jsx` (every list and record). The offline demo (`npm run build:demo`) swaps the API for a captured snapshot (`web/src/demo/`).
