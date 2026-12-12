# Hex API

All routes are under `/api`. Changes need the `x-hex-csrf: 1` header and a signed-in session, except where noted.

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

## Hex
- `GET /api/modules/hex/summary`: Bedrock figures, attention list, status per list, recent records
- `GET /api/strata/estate`: databases with zone, size, status, backups, pipelines and catalog; pipelines; outside systems (any Hex role)
- `GET /api/strata/map`: every table in Hex's own database with keys and links (analyst or DBA)
- `GET /api/strata/map?db=NAME`: another database's table map from its loaded or sample catalog (any Hex role)
- `GET /api/strata/catalog-queries`: the catalog query for each platform
- `POST /api/strata/estate/catalog` `{ database, text }` (DBA): load a catalog from CSV or JSON; `DELETE /api/strata/estate/catalog?db=NAME` (DBA)
- `GET /api/strata/health`, `GET /api/strata/checks`, `GET /api/strata/jobs?kind=all|structure|rules|access|data`, `GET /api/strata/tables/:name/sample` (analyst or DBA)

## Lists and records
- `GET /api/datasets/:id` (e.g. `str_dbestate`, `str_dbpipes`, `str_dbbackups`, `str_dbquality`, `str_dbaccess`, `str_dbaudit`)
- `POST /api/datasets/:id/rows` `{ values }`, `PATCH /api/datasets/:id/rows/:rowId`
- `GET /api/records/:dataset/:rowId`, comments and files on records

## Admin
- Users: `GET/POST /api/admin/users`, `PATCH /api/admin/users/:id`; groups: `GET/POST /api/admin/groups`; activity: `GET /api/admin/activity`
- Roles: `PUT /api/admin/access/:userId/hex` `{ role: viewer | analyst | dba | none }`
- Microsoft sign-in: `GET /api/admin/microsoft`
- Reports: `GET /api/reports/library`, `POST /api/reports/run`, schedules under `/api/reports/schedules`, runs under `/api/reports/runs`
- Workflows: `/api/workflows`; automations: `/api/automations`; import: `/api/import/…`

## Monitoring (`/api/monitor`)
Viewers can read everything except sessions, locks and query text. Analysts can also acknowledge incidents and add notes. DBAs can change everything. See [MONITORING.md](MONITORING.md).

| Method | Path | Who | What |
|---|---|---|---|
| GET | /api/monitor/meta | any | Engines, metric catalog, ranges, settings, your role, estate rows to link |
| GET | /api/monitor/overview | any | Every monitored database with status, latest figures and last-hour trends; open and recently cleared incidents |
| GET | /api/monitor/targets | any | Monitored databases (never the password) |
| GET | /api/monitor/targets/:id | any | One database: status, latest reading of each metric, server info, incidents, rules, backup record |
| GET | /api/monitor/targets/:id/series?metrics=a,b&range=1h\|6h\|24h\|7d\|14d | any | Readings in time buckets |
| GET | /api/monitor/targets/:id/detail/:kind | any; sessions, locks, queries need analyst | Latest sessions, locks, queries, replication or backups |
| POST | /api/monitor/test | DBA | Try a connection without saving |
| POST | /api/monitor/targets | DBA | Add a database (checked straight away) |
| PUT | /api/monitor/targets/:id | DBA | Change, pause or resume (an empty password keeps the saved one) |
| DELETE | /api/monitor/targets/:id | DBA | Stop monitoring and remove its history |
| POST | /api/monitor/targets/:id/poll | DBA | Check now |
| GET | /api/monitor/setup-sql?engine=postgres&db=name | any | The script that creates the monitoring login |
| GET / POST | /api/monitor/rules | any / DBA | List or add alert rules |
| PUT / DELETE | /api/monitor/rules/:id | DBA | Change or remove a rule |
| GET | /api/monitor/incidents?status=live\|open\|acknowledged\|resolved\|all&target=id | any | Incidents with counts |
| GET | /api/monitor/incidents/:id | any | One incident with its timeline, its metric's readings and the people it can be assigned to |
| POST | /api/monitor/incidents/:id/ack | analyst | Acknowledge, with an optional note |
| POST | /api/monitor/incidents/:id/note | analyst | Add a note |
| POST | /api/monitor/incidents/:id/assign | DBA | Assign to someone, or no one |
| POST | /api/monitor/incidents/:id/resolve | DBA | Resolve, with an optional note |
| PUT | /api/monitor/settings | admin | How long readings are kept |
