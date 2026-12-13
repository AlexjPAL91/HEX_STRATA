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
| GET | /api/monitor/targets/:id/detail/:kind | any; sessions, locks, queries need analyst | Latest sessions, locks, queries, replication, backups, or `engine` (that engine's own panels: SQL Server files, Oracle tablespaces, Snowflake warehouses) |
| POST | /api/monitor/test | DBA | Try a connection without saving |
| POST | /api/monitor/targets | DBA | Add a database (checked straight away). `engine` is postgres, sqlserver, oracle, mysql, mongodb or snowflake; `extra` holds engine settings (MongoDB `authSource`, `replicaSet`; Snowflake `warehouse`, `role`, `historyEveryMin`). For Snowflake the password is the private key (PEM) |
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

### Hex agents
| Method | Path | Who | What |
|---|---|---|---|
| GET | /api/monitor/agents | any | Every agent: status, host, version, latest host readings, what it reported it does, its databases |
| GET | /api/monitor/agents/:id | any | One agent, plus its activity, 24 hours of host readings and its databases' log errors |
| POST | /api/monitor/agents | DBA | Add an agent `{ name, note }`; returns its token (once) and a config to start from |
| POST | /api/monitor/agents/:id/token | DBA | Issue a new token; the old one stops working |
| PUT | /api/monitor/agents/:id | DBA | Rename, note, switch on or off |
| DELETE | /api/monitor/agents/:id | DBA | Remove (its databases stay, without readings) |
| GET | /api/monitor/agents/download | DBA | The agent as a zip |
| GET | /api/monitor/targets/:id/logs?range=1h\|6h\|24h\|7d&level=all\|errors\|WARNING\|SLOW&q= | analyst | Log lines over time, the most frequent messages and the latest lines |

### The agent API (`/api/agent`, `Authorization: Bearer hexa_…`)
Called by the agent, not by people; outside the sign-in and CSRF checks. An agent can report only on databases assigned to it.

| Method | Path | What |
|---|---|---|
| POST | /api/agent/hello | On start and every 10 minutes: version, host, OS, interval, and the databases and logs in its config. Returns the databases Hex assigned to it, and the names it doesn't recognise |
| POST | /api/agent/report | One database's readings `{ targetId, at, took, result }` or `{ targetId, error }` |
| POST | /api/agent/host | Host readings `{ cpuPct, memPct, diskPct, diskFreeBytes, load1, cpus, memBytes, uptimeSec }` |
| POST | /api/agent/logs | Log lines `{ targetId, lines: [{ at, level, message, detail, user, app, durationMs }] }` (up to 2,000) |

## Dex (`/api/dex`)
Dex reads Hex as the person asking, so it sees what their role allows. Conversations are private to each person.

| Method | Path | What |
|---|---|---|
| GET | /api/dex/status | `{ mode: 'builtin' \| 'claude', model }` |
| POST | /api/dex/ask | `{ message, conversationId?, context?: { page, targetId } }` → `{ conversationId, message: { text, links, tools, mode } }` (30 a minute) |
| GET | /api/dex/conversations | Your conversations |
| GET / DELETE | /api/dex/conversations/:id | One conversation with its messages, or delete it |

## Wave 4, Find and fix faster, Automate with Dex
| Method | Path | Who | What |
|---|---|---|---|
| GET / POST | /api/dashboards | any | Your dashboards and the shared ones / make one `{ name, shared, tiles: [{ id, type, w, h, title, config }] }` |
| GET / PUT / DELETE | /api/dashboards/:id | any (owner, or a DBA for shared) | One dashboard |
| POST | /api/dashboards/:id/copy | any | Your own copy |
| GET | /api/monitor/targets/:id/series?range=30d\|90d\|1y | any | Long ranges, from the hourly roll-ups (`rollup: true`) |
| GET | /api/monitor/drift | any | Every tracked setting across databases, with the odd ones out and each role's usual value |
| GET | /api/monitor/security?days=&target=&kind= | any | Signals, counts, per-day totals and each database's security checks |
| POST | /api/monitor/security/:id/review | analyst | Mark reviewed (again to reopen) |
| GET | /api/monitor/targets/:id/tuning/indexes\|vacuum\|plans\|deadlocks\|waits?hours= | analyst | Index advisor, vacuum and bloat, plan changes, deadlocks, waits per query |
| GET | /api/monitor/targets/:id/queries/:qid/advice | analyst | Plain-language reading of a query's plan, and indexes to add |
| GET / POST | /api/monitor/runbooks | any / DBA | Runbooks |
| PUT / DELETE | /api/monitor/runbooks/:id | DBA | Change or remove |
| GET | /api/monitor/incidents/:id/runbooks | any | Matching runbooks with the steps done |
| POST | /api/monitor/incidents/:id/steps | analyst | `{ runbookId, step, done }` |
| GET | /api/monitor/fixes?status=all\|waiting\|open | any | Fixes, with the kinds Hex knows |
| POST | /api/monitor/fixes | analyst | Ask for a fix `{ targetId, kind, params, reason, incidentId }`; Hex builds the SQL in the database's own dialect and returns `{ id, sql }`. Oracle sessions need `params.serial`; SQL Server and MySQL name the index's `table` to drop or rebuild it |
| POST | /api/monitor/fixes/:id/approve \| reject | DBA, not the asker | Decide, with `{ note }`; approval runs it (fix login, agent, or by hand) |
| POST | /api/monitor/fixes/:id/done | DBA | Mark an approved fix run by hand |

## SLOs, notification channels and the weekly report
| Method | Path | Who | What |
|---|---|---|---|
| GET | /api/slo | any | Every database's SLOs: tier, attainment, budget left, a daily burn-down, when it runs out at the recent pace |
| GET | /api/slo/:id | any | One database's |
| PUT | /api/slo/settings | DBA | `{ tiers: { 1, 2, 3: { name, avail, latencyMs, latencyPct, days, examples } }, defaultTier, maintenanceCounts }` |
| PUT | /api/monitor/targets/:id/tier | DBA | `{ tier: 1 \| 2 \| 3 }` |
| GET | /api/notify/channels | DBA | Shared destinations (no secrets), email and Twilio status, the public URL, the last 60 deliveries |
| POST / PUT / DELETE | /api/notify/channels[/:id] | admin | `{ kind: teams \| slack \| webhook \| pagerduty, name, url \| routingKey, signingSecret?, minSeverity, targetIds, groupId, onClear, security, enabled }` |
| POST | /api/notify/channels/:id/test | DBA | Send a test message |
| PUT | /api/notify/sms | admin | `{ sid, token, from }` for Twilio, or `{ clear: true }` |
| GET / PUT | /api/me/channels | any | Your email, text and call choices `{ emailOn, emailMin, phone, smsOn, smsMin, callOn }` |
| POST | /api/me/channels/test | any | Send yourself a test on each channel you turned on |
| GET | /api/monitor/weekly?week= | any | The weekly report for the week holding that date (saved weeks come from the archive) and the last 12 weeks |
| GET / PUT | /api/me/weekly | any | `{ weekly: true }` to get it every Monday |

## Planned maintenance
| Method | Path | Who | What |
|---|---|---|---|
| GET | /api/maintenance?from&to | any | Windows (with their runs, next run, freeze clashes, the alert rules and what they held), freezes, holidays for the chosen regions |
| GET | /api/maintenance/:id | any | One window, with the workflow's decisions and past runs |
| POST | /api/maintenance/check | DBA | A draft's next runs and the freezes they fall in |
| POST | /api/maintenance | DBA | Schedule `{ title, kind, details, targetIds, estateIds, startsAt, minutes, tz, repeat: { freq, every, week, until }, impact, ticket, ownerId, alerts: { mode: silence\|expected\|custom, rules: [{ severity, area, action }] }, graceMin, emergency, emergencyReason }`; other DBAs are asked to approve |
| PUT | /api/maintenance/:id | DBA | Change it; changing when, where, impact or alerts needs approving again |
| POST | /api/maintenance/:id/approve \| reject | DBA, not the one who scheduled or last changed it | `{ note }`. Approval fails inside a blocking freeze unless it's an emergency |
| POST | /api/maintenance/:id/cancel | DBA | Cancel it and every future run |
| GET | /api/maintenance-freezes/recommended | any | Freezes recommended for the next year |
| PUT | /api/maintenance-freezes/regions | DBA | `{ regions: ['US', 'MX', …] }` |
| POST | /api/maintenance-freezes | DBA | Add or accept one `{ name, startsAt, endsAt, scope, region, mode, why, key, source }` |
| PUT / DELETE | /api/maintenance-freezes/:id | DBA | Change or remove one |
| POST | /api/maintenance-freezes/dismiss | DBA | `{ key }`: don't recommend it again |
| POST | /api/hooks/deploy | `Authorization: Bearer <DEPLOY_WEBHOOK_SECRET>` (no session) | A build pipeline reports a push `{ database, title, detail?, at? }`; it shows in blue on the maintenance calendar and as a marker on the database's charts |
| GET | /api/monitor/targets/:id/maintenance | any | The window running on a database now, or its next one |
| PUT | /api/monitor/targets/:id/fix-login | DBA | `{ username, password }`: the login fixes run with (empty username removes it) |
| GET / PUT | /api/monitor/routing | any / DBA | Routes, owner groups and groups / save `{ routes, owners }` |
| GET | /api/monitor/routing/preview?target=&severity=&metric= | any | Who would be told |
| GET / PUT | /api/me/monitor-prefs | any | Your lowest severity, muted databases and digest settings |
| GET | /api/dex/digests, /api/dex/digests/:id | any | Your digests |
| POST | /api/dex/digest/now | any | Make today's digest now |
| GET / PUT | /api/monitor/problems/:id/writeup | any / analyst | A problem's write-up (a live draft while it's open) / edit it |
| POST | /api/monitor/problems/:id/writeup/redo | analyst | Write it again |
| POST | /api/dex/chat/code | any | A one-time code to link Teams or Slack |
| GET / DELETE | /api/dex/chat/links[/:platform] | any | Your linked chat accounts |
| GET | /api/dex/chat/status | any | Whether Slack and Teams are set up, and their URLs |
| POST | /api/chat/slack | Slack (signed) | The /dex slash command |
| POST | /api/chat/teams | Teams (signed) | The Dex outgoing webhook |
| POST | /api/agent/fixes, /api/agent/fixes/:id | agent token | Approved fixes for the agent's databases / the result |
