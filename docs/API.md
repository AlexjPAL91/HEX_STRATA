# Strata API

All routes are under `/api`. Changes need the `x-axis-csrf: 1` header and a signed-in session, except where noted.

## Sign-in and you
- `POST /api/auth/login` `{ email, password }`, `POST /api/auth/logout`, `POST /api/auth/set-password` `{ token, password }`, `POST /api/auth/change-password`
- `GET /api/auth/config`; `GET /api/auth/microsoft/start` (Microsoft sign-in)
- `GET /api/me`: you, your areas and menus, preferences, unread count
- `PUT /api/me/preferences` `{ mode, scheme, density, width }`
- `GET /api/notifications`, `POST /api/notifications/read`
- `GET /health`, `GET /api/health` (no sign-in)

## Appearance
- `GET /api/look` (no sign-in): brand, estate, tables, dashboard
- `PUT /api/admin/look` (admin): the whole look; `DELETE /api/admin/look` (admin): back to the defaults

## Strata
- `GET /api/modules/paldb/summary`: Bedrock figures, attention list, status per list, recent records
- `GET /api/strata/estate`: databases with zone, size, status, backups, pipelines and catalog; pipelines; outside systems (any Strata role)
- `GET /api/strata/map`: every table in Strata's own database with keys and links (analyst or DBA)
- `GET /api/strata/map?db=NAME`: another database's table map from its loaded or sample catalog (any Strata role)
- `GET /api/strata/catalog-queries`: the catalog query for each platform
- `POST /api/strata/estate/catalog` `{ database, text }` (DBA): load a catalog from CSV or JSON; `DELETE /api/strata/estate/catalog?db=NAME` (DBA)
- `GET /api/strata/health`, `GET /api/strata/checks`, `GET /api/strata/jobs?kind=all|structure|rules|access|data`, `GET /api/strata/tables/:name/sample` (analyst or DBA)

## Lists and records
- `GET /api/datasets/:id` (e.g. `str_dbestate`, `str_dbpipes`, `str_dbbackups`, `str_dbquality`, `str_dbaccess`, `str_dbaudit`)
- `POST /api/datasets/:id/rows` `{ values }`, `PATCH /api/datasets/:id/rows/:rowId`
- `GET /api/records/:dataset/:rowId`, comments and files on records

## Admin
- Users: `GET/POST /api/admin/users`, `PATCH /api/admin/users/:id`; groups: `GET/POST /api/admin/groups`; activity: `GET /api/admin/activity`
- Roles: `PUT /api/admin/access/:userId/paldb` `{ role: viewer | analyst | dba | none }`
- Microsoft sign-in: `GET /api/admin/microsoft`
- Reports: `GET /api/reports/library`, `POST /api/reports/run`, schedules under `/api/reports/schedules`, runs under `/api/reports/runs`
- Workflows: `/api/workflows`; automations: `/api/automations`; import: `/api/import/…`
