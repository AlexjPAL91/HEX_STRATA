# Monitoring

Hex connects to each monitored database with a read-only login, checks it on its own interval (15 seconds to an hour), keeps every reading, and opens an incident when a reading crosses an alert rule for long enough. Incidents close by themselves when things are back to normal, or a DBA resolves them.

**Ready now:** PostgreSQL 10 and later, including Azure Database for PostgreSQL, Amazon RDS and Aurora, Google Cloud SQL and Neon.
**Next:** a Hex agent for databases Hex can't reach directly, then SQL Server / Azure SQL, Oracle, MySQL, MongoDB and Snowflake. They can already be added under Monitored databases; Hex starts checking them once their collector ships.

## Pages (Hex › Monitoring)
- **Live monitoring**: every monitored database as a card (up or down, response time, connections, transactions, cache hits, last hour's trend), open incidents and what cleared in the last 7 days. Refreshes every 30 seconds.
- **A database's monitor** (`/hex/monDb/<id>`): status bar and open incidents, then tabs:
  - *Overview*: headline figures and a chart per metric over 1 hour to 14 days, with the alert rule drawn as a dashed line.
  - *Top queries*: from `pg_stat_statements`, time spent since the previous check and since statistics were last reset. Hex's own monitoring queries are left out.
  - *Sessions and locks*: blocking chains, with the session at the head of each chain, and every client session in this database.
  - *Backups and replication*: WAL archiving (last archived, failures), the database's record from Backups and recovery, replicas with their lag, replication slots and the WAL they hold back.
  - *Alerts*: this database's incidents and the rules that apply to it.
- **Incidents**: open, acknowledged and resolved. Each incident has a chart of its metric, a timeline, notes and an assignee.
- **Alert rules**: metric, threshold, how long it must last, severity, and which databases the rule covers (every database, one engine, or one database). Hex starts with 13 rules.
- **Monitored databases**: add, test, change, pause and remove databases. Admins also set how long readings are kept (14 days by default).

Monitored databases linked to a row in **Databases** colour the estate map on Bedrock with their live status. A database's live status replaces its recorded status on the map when the live status is worse. The map's details panel has a **Live monitor** button.

## Who can do what
| | Viewer | Analyst | DBA / admin |
|---|---|---|---|
| Status, charts, backups and replication, incidents, rules | ✓ | ✓ | ✓ |
| Sessions, locks and query text | | ✓ | ✓ |
| Acknowledge incidents, add notes | | ✓ | ✓ |
| Resolve and assign incidents; add or change databases and rules; check now | | | ✓ |
| How long readings are kept | | | admins |

## Adding a PostgreSQL database
1. On the database, as an admin, run the script Hex shows on the **Monitored databases** page. It creates the `hex_monitor` login with the built-in `pg_monitor` role, so the login can read statistics but not table data. For Top queries, also run `CREATE EXTENSION pg_stat_statements` (the library must be in `shared_preload_libraries`, which is the default on most cloud services).
2. Let Hex's address through the database's firewall. On Render, the outbound addresses are under the service's *Connect › Outbound* tab.
3. In Hex: **Monitored databases › Monitor a database**. Link the database to its estate row, enter its host, port, database name, login and password, then **Test connection** and **Save and start checking**.

The password is encrypted with AES-256-GCM using `MONITOR_KEY` and is never sent back to the browser. Set `MONITOR_KEY` before adding databases (the Render blueprint generates one). Without it, Hex makes a key and stores it in its own database, and Admin shows a warning. If the key changes, enter each database's password again.

## What Hex measures (PostgreSQL)
| Metric | Source |
|---|---|
| Up, response time | Whether Hex could connect and run its checks, and how long that took |
| Connections, connections used % | `pg_stat_activity` (server-wide, against `max_connections`) |
| Active, idle in transaction, blocked sessions; longest query, longest idle transaction, longest transaction | `pg_stat_activity` and `pg_blocking_pids()`, for this database |
| Transactions, rollbacks, rows read and written per second; cache hit ratio; deadlocks; temp files | `pg_stat_database`, as the change since the previous check |
| Database size, transaction ID age | `pg_database_size()`, `age(datfrozenxid)` |
| Replication lag, replicas | `pg_stat_replication` on a primary; `pg_last_xact_replay_timestamp()` on a replica |
| Since last WAL archived, archive failures | `pg_stat_archiver`, while `archive_mode` is on |

## Running it
- The scheduler checks every 15 seconds for databases that are due, four at a time. Only failed rounds are written to the job history. *Jobs and change log* shows the "Database monitoring" job.
- Each database checked every minute adds about 30,000 readings a day. A daily clean-up removes readings past the retention period, and resolved incidents after a year.
- **Render's free plan sleeps** after 15 minutes without visitors. While it sleeps, nothing is checked. For real monitoring, use a paid instance (Starter or above), which runs all the time.
- Hex survives its own database dropping connections (a restart, a fail-over, or Neon scaling to zero).

## Notifications
Today, opened critical and warning incidents, and cleared critical incidents, go to every active DBA and admin as Hex notifications (the bell). Email, Microsoft Teams and Slack will be added as channels in `server/src/monitor/channels.js`. Each channel has the same `send(event, incident, target, rule)` shape.

## Code
- `server/src/monitor/index.js`: engines, the metric catalog, `poll`, `record`, `evaluate` (rules → incidents), the scheduler `tick` and `cleanUp`.
- `server/src/monitor/collectors/postgres.js`: the PostgreSQL collector and its setup script. Each new engine adds a collector with the same `connect`, `collect` and `setupSql` exports.
- `server/src/monitor/routes.js`: `/api/monitor/*`.
- `server/src/monitor/secrets.js`: password encryption.
- `server/src/monitor/channels.js`: where incident news goes.
- `server/src/modules/generated/hex/migrations/002_monitoring.sql`: tables and the starter rules.
- `web/src/pages/hex/Monitor.jsx` (pages) and `charts.jsx` (line charts and sparklines).
- Tests: `server/test/04-monitor.test.js`. The test database monitors itself through a real `hex_monitor` login.
