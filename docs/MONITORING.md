# Monitoring

Hex connects to each monitored database with a read-only login, checks it on its own interval (15 seconds to an hour), keeps every reading, and opens an incident when a reading crosses an alert rule for long enough. Incidents close by themselves when things are back to normal, or a DBA resolves them.

**Ready now:** PostgreSQL 10 and later, including Azure Database for PostgreSQL, Amazon RDS and Aurora, Google Cloud SQL and Neon.
**Also ready:** the **Hex agent**, for PostgreSQL databases Hex can't reach directly. It also measures the database server and reads the database logs.
**Next:** SQL Server / Azure SQL, Oracle, MySQL, MongoDB and Snowflake. They can already be added under Monitored databases; Hex starts checking them once their collector ships.

## Pages (Hex › Monitoring)
- **Live monitoring**: every monitored database as a card (up or down, response time, connections, transactions, cache hits, last hour's trend), open incidents and what cleared in the last 7 days. Refreshes every 30 seconds.
- **A database's monitor** (`/hex/monDb/<id>`): status bar and open incidents, then tabs:
  - *Overview*: headline figures and a chart per metric over 1 hour to 14 days, with the alert rule drawn as a dashed line.
  - *Top queries*: from `pg_stat_statements`, time spent since the previous check and since statistics were last reset. Hex's own monitoring queries are left out.
  - *Sessions and locks*: blocking chains, with the session at the head of each chain, and every client session in this database.
  - *Backups and replication*: WAL archiving (last archived, failures), the database's record from Backups and recovery, replicas with their lag, replication slots and the WAL they hold back.
  - *Logs* (databases checked through an agent): log lines over time by kind (errors, warnings, slow statements), the most frequent messages, and the latest lines with their detail, user and application. Filter by kind; search messages and details.
  - *Alerts*: this database's incidents and the rules that apply to it.
  - With an agent, *Overview* adds **Server CPU, memory and disk** charts, and the status bar links to the agent.
- **Incidents**: open, acknowledged and resolved. Each incident has a chart of its metric, a timeline, notes and an assignee.
- **Alert rules**: metric, threshold, how long it must last, severity, and which databases the rule covers (every database, one engine, or one database). Hex starts with 13 rules.
- **Monitored databases**: add, test, change, pause and remove databases. *Connect* is **Directly from Hex** or **Through a Hex agent**. Admins also set how long readings are kept (14 days by default).
- **Hex agents**: every agent as a card: online or not, its host, version, and live CPU, memory and disk. Each card spells out **what it does**: the databases it checks and how often, the server it measures, and the log files it reads. It also flags anything in its config that Hex doesn't monitor. Open an agent for its databases, 24 hours of server charts, its counters and its activity (starts, failed checks, token changes). DBAs add agents, issue new tokens, switch agents off and remove them, and download the agent.

Monitored databases linked to a row in **Databases** colour the estate map on Bedrock with their live status. A database's live status replaces its recorded status on the map when the live status is worse. The map's details panel has a **Live monitor** button.

## Insights
- **Database load** (on each database's Overview): every check samples the active sessions 5 times, a second apart, and charts the average number busy at once, stacked by what they wait on (CPU, IO, Lock, LWLock, IPC, Client, Other). Analysts and DBAs can drag across the chart to list the queries, users and apps behind the load in that window. The `db_load` metric has its own rules and band. The pauses between samples are not counted in response time.
- **Learned baselines:** every hour, Hex works out what is normal for each database and metric by hour of the week (4 weeks of history). It uses robust statistics, the median and the spread of the middle half of readings, so trouble that recurs now and then isn't learned as normal. Until an hour has 20 readings, it falls back to the last 7 days as a whole, once that has 30 readings. Charts shade the normal band and mark readings outside it with red dots.
  - Rules can compare against normal instead of a fixed value: **Compare with › What's normal (learned)**. Choose high or low, a sensitivity of 2, 3 or 4 standard deviations, and a floor so tiny values never alert.
  - Five starter rules use this: unusual load, unusually slow, unusual connections, throughput dropped, and unusual rollbacks. Anomaly rules wait until Hex has learned the database's normal.
- **Problems** (Monitoring › Problems): an incident that opens within 30 minutes of a live problem's last activity on the same database joins that problem.
  - **Root cause:** Hex picks as the likely root cause the incident that nothing else in the problem can explain, using a cause-and-effect map in `monitor/insights.js` (for example, blocked sessions can cause long queries, load, connection pile-ups and slow responses). If several qualify, it picks the earliest.
  - **Evidence:** each incident keeps what Hex saw when it opened. For blocking, that's the session holding the lock, with its user, app, query and how long its transaction has been open. For long queries, the session and query. For connections, which apps they come from. For load, the busiest work and waits.
  - **The problem page** shows the root cause card, a "How it spread" graph, a timeline, the database load during the problem, and each metric's chart. A problem closes when all its incidents have cleared; a DBA can also resolve it.
- **Topology** (Monitoring › Topology): applications on the left (from the sessions' application names), monitored databases as hexagons in the middle, and replicas and pipelines on the right.
  - Hexagons are coloured by live health and sized by load. Connection lines are as thick as the number of connections, animated while sessions are running, and red where sessions are waiting on locks.
  - Replication links show their lag. Select anything to highlight what it's connected to.
- **Query intelligence** (each database's Queries tab, analysts and DBAs): each check records every query's calls, time and rows in 5-minute buckets.
  - The tab lists the last 24 hours with each query's share of time, an hourly trend of time per call, and a flag when a query is at least 2× slower per call than in the 7 days before (20+ calls each side, and at least 5 ms slower). New queries are marked.
  - Open a query for its history charts and execution plan. Hex asks PostgreSQL for the plan without running the query: `EXPLAIN (GENERIC_PLAN)` on PostgreSQL 16+ for queries with $1 parameters, or plain `EXPLAIN` otherwise.
  - Plans need the monitoring login to read the tables: `GRANT pg_read_all_data TO hex_monitor;` (PostgreSQL 14+). Without it, Hex says so.

## Visual pack (wave 1)
- **Live monitoring › Databases** has three views (Hex remembers your choice):
  - **Cards:** a card per database.
  - **Hexagons:** a honeycomb, coloured by health, showing load, with trouble sorted to the front.
  - **Heatmap:** databases × key readings (load, response, connections, transactions, cache hits, blocked sessions, longest query, replication lag). Each cell darkens the further it is from that database's normal, in the direction that's bad (`GET /api/monitor/fleet`); an alert open on a reading rings the cell.
- **Each database's Overview:**
  - **At a glance:** four gauges (connections used, cache hits, storage used, transaction ID age) with their zones.
  - **Storage forecast:** a trend line fitted to the last 30 days of daily sizes, carried forward to the storage limit. The limit is set in the database's Settings (*Storage limit (GB)*); with it, the forecast says when the database fills up.
  - **Time per call:** a heatmap of how long calls took, from query history (`/latency`): time across, bands of 0.1 ms to 3 s up, darker for more calls.
- **Incidents** has a calendar of the last 26 weeks. Each day's square darkens with more incidents and is ringed red on a day with a critical one. Select a day to list its incidents.
- **Event markers:** deploys, configuration changes, maintenance, restarts and notes show as diamonds on every chart, including the load chart.
  - Analysts and DBAs add events with **Add event** on a database's page, for one database or for every database.
  - Hex adds restarts and version upgrades by itself.
  - The API is `GET/POST /api/monitor/events` and `DELETE /api/monitor/events/:id` (DBAs).

## Hex agents
An agent is a small Node.js program (`agent/`) that runs inside a network Hex can't reach. It only connects out, to Hex over HTTPS, so nothing has to be opened inward.
- **Each round** (its `interval`, 60 s by default), it checks each database in its config file with the same collector Hex uses directly. Then it measures its own server (CPU, memory, disk, load) and sends everything to Hex.
- **Every 15 seconds,** it reads new lines from the database logs and sends errors, warnings and slow statements.
- **Logs:** the agent reads text logs whose line prefix starts with a timestamp, and `csvlog`. It follows rotated files (`postgresql-*.log`). Ordinary `LOG` lines are dropped, except `duration:` lines, which become slow statements (set `log_min_duration_statement`).
- **Passwords:** database passwords stay in the agent's `hex-agent.json` and never reach Hex. Hex keeps only a SHA-256 fingerprint of each agent's token and shows the token once. A new token stops the old one at once.
- **Assignment:** a database set to *Through a Hex agent* gets readings only from the agent it's assigned to. If no agent is chosen, the first agent whose config names it takes it on. An agent can report only on its own databases.
- **Status:** an agent is *online* if heard from within three intervals (at least 3 minutes). Starting with an older version than Hex offers shows *Update available*.
- **Host alert rules:** host disk nearly full (>90% for 5 min, warning), host disk full (≥97%, critical), host CPU busy (>90% for 10 min) and host memory nearly full (>95% for 10 min). Server CPU and memory also learn a normal band.
- **Install:** *Hex agents › Download the agent* gives a zip with the program, a `Dockerfile` and a systemd unit. Instructions are in `agent/README.md`. Log lines are kept as long as readings.

## Sample data
**Monitored databases › Sample monitoring data** (admins) adds five pretend PostgreSQL databases: orders-prod with its orders-replica, billing-pg, Axis app (sample) and inventory-pg.
- **History:** a week of readings (15-minute steps, then every minute for the last day), learned baselines, and three days of incidents and problems replayed from the scripted trouble. They also come with storage limits and a few events.
- **Agents:** orders-prod, orders-replica and inventory-pg are checked through sample agents (orders-db01, orders-db02, warehouse-01). These come with server readings and logs: lock timeouts, a deadlock and the archiving batch's slow updates on orders-prod, recovery conflicts on the replica, and a warehouse scanner failing to sign in to inventory-pg. The warehouse server's disk is over 90%, so its incident is already open. warehouse-01 runs an older agent version. A fourth agent, plant-historian, stopped reporting two days ago, and its config names two databases Hex doesn't monitor.
- **Live:** after loading, the simulator checks them every minute like real databases. orders-prod has a lock storm at :10 every third hour (UTC), and its replica falls behind during it. billing-pg has a slow full-table read at :35 every fourth hour, and its payments query is 2.7× slower since a deploy 20 hours ago.
- **Notifications:** samples send none and are marked "Sample". **Remove sample data** takes away everything they added, including the orders-prod and billing-pg rows in Databases and two pipelines.
- **New installs:** with `LOAD_DEMO_DATA=true`, the samples load by themselves on the first start.
- The simulator is in `server/src/monitor/sample.js`.

## Dex
The silver hexagon in the top bar opens **Dex**, Hex's assistant. Ask in plain words, for example:
- How is everything doing? / Is anything wrong?
- Which queries got slower? / What changed on billing-pg in the last 2 days?
- When will storage run out? / What does each agent do?
- Any errors in the inventory-pg log?

**How it answers**
- **Reading Hex:** Dex looks things up through Hex's own API **as the person asking**, so it sees exactly what their role allows. A viewer asking about query text is told it's for analysts and DBAs. Dex only reads: it can't change Hex or the databases.
- **Tools:** Dex has 8: estate overview, open problems (with likely causes), one database's summary, top and regressed queries, what changed (events and incidents in a window), storage forecast, agents, and a database's log.
- **Built-in answers** (the default) pick tools from the question's words and join their plain-language summaries. On a database's page, "this database" means that one; a database named in the question wins.
- **With Claude:** set `ANTHROPIC_API_KEY` (and optionally `DEX_MODEL`, default `claude-sonnet-5-5`). Claude then reads the question, decides which tools to call (up to 6 rounds), and writes the answer from what they return. If Claude can't be reached, Dex answers built-in and says so.
- **Each answer** shows links to the pages that show more, and which tools it used.

**Conversations** are kept per person (the clock button lists them; delete any). The panel suggests questions for the page you're on.

**Code:** `server/src/dex/` (`tools.js`, `brain.js`, `routes.js`), `web/src/dex.jsx`, migration `006_dex.sql`. The mark (`DexMark`) is redrawn from `docs/brand/dex-mark.png`.

## Who can do what
| | Viewer | Analyst | DBA / admin |
|---|---|---|---|
| Status, charts, backups and replication, incidents, rules | ✓ | ✓ | ✓ |
| Sessions, locks, query text and database logs | | ✓ | ✓ |
| Hex agents: see them and what they do | ✓ | ✓ | ✓ |
| Add agents, new tokens, switch off or remove, download | | | ✓ |
| Ask Dex (it sees what you see) | ✓ | ✓ | ✓ |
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
- `server/src/monitor/insights.js` (baselines, evidence, problems and root cause) and `insights-routes.js` (load, queries and plans, problems, topology).
- `server/src/modules/generated/hex/migrations/002_monitoring.sql`: tables and the starter rules.
- `web/src/pages/hex/Monitor.jsx`, `Problems.jsx`, `Topology.jsx`, and `charts.jsx` (line charts with normal bands, the load chart, sparklines and the plan tree).
- `server/src/modules/generated/hex/migrations/003_insights.sql`: load samples, baselines, problems, query history and the anomaly rules.
- `server/src/monitor/agents.js`: the agent API (`/api/agent/*`), agent admin, host readings and logs. `agent/`: the agent itself.
- Tests: `server/test/04-monitor.test.js`, `05-insights.test.js`, `06-sample.test.js`, `07-agent.test.js` (the real agent end to end against a real PostgreSQL) and `08-dex.test.js`. The test database monitors itself through a real `hex_monitor` login.
