# Monitoring

Hex connects to each monitored database with a read-only login, checks it on its own interval (15 seconds to an hour), keeps every reading, and opens an incident when a reading crosses an alert rule for long enough. Incidents close by themselves when things are back to normal, or a DBA resolves them.

**Engines:** PostgreSQL, SQL Server and Azure SQL, Oracle, MySQL and MariaDB, MongoDB (including Atlas) and Snowflake. Each can be checked directly by Hex or through a **Hex agent** inside your network. The agent also measures the database server and reads PostgreSQL's logs.

| Engine | Tested against |
|---|---|
| PostgreSQL | A real PostgreSQL 16 server, directly and through the agent |
| MySQL / MariaDB | A real MariaDB 10.11 server, directly and through the agent, fixes included |
| SQL Server, Oracle, MongoDB, Snowflake | Stand-ins that answer each query the way the real system views and APIs do. Their servers couldn't run in the build environment, so try each against a real database before relying on it. |

## Where things are
Hex has six workspaces along the top:
- **Estate** and **Hex database**: unchanged.
- **Monitoring**: Live monitoring, Dashboards, Problems, Incidents, Topology, Tuning, Fixes.
- **Governance**: adds Config drift and Security signals.
- **Admin**, for DBAs and admins:
  - **Monitoring setup** (Alert rules, Monitored databases, Hex agents, Runbooks, Alert routing, Teams and Slack), for DBAs.
  - For admins, also the platform's own pages (people, access, appearance, reports, import).
- **Configure**, for everyone's own settings: Preferences, Notifications, Alerts and digest, Daily digests, Dex in Teams and Slack.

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
- **Alert rules**: metric, threshold, how long it must last, severity, and which databases the rule covers (every database, one engine, or one database). Hex starts with 13 rules. The list can be searched (names, notes, metrics, log searches), filtered by severity, status (firing, quiet, off), metric area, what the rule compares with, what it applies to and team, and sorted by any column (select a heading, or use Sort by). The filters stay in the page address, so a filtered list can be bookmarked or shared.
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

## Dashboards and wall mode
**Monitoring › Dashboards** holds boards of tiles on a 12-column grid.
- **Tiles:** chart (any metric, 1 hour to a year), number (latest value with its last hour), database load, storage forecast, fleet hexagons, open alerts, problems, security, agents, and a note.
- **Who sees them:** a dashboard is private to its owner or shared with everyone. Its owner, or a DBA for shared ones, changes it; anyone can make a copy.
- **Wall mode:** full screen with large type and a clock. It refreshes every 30 seconds and rotates through the shared dashboards (30 seconds to 5 minutes each). Space pauses, the arrow keys step, and Esc leaves.

## Planned maintenance (Estate › Maintenance)
Planned work on the databases, as **cards** (running now, waiting for approval, coming up, recently finished), on a **calendar** (month view, freezes hatched, holidays listed, the selected day's agenda below), and the **freezes** in place and recommended. Each monitored database's page shows the window running now or the next one.

**Scheduling and approval.** A DBA schedules a window: what's done, its kind, the monitored databases and any estate databases Hex doesn't monitor, when it starts (the organisation's time zone), how long it lasts, whether it repeats (daily, weekly, monthly on the same weekday such as the second Sunday, or the same date, optionally until a date), its impact (none, slower, read-only, downtime), the change ticket, the owner and the grace period after it ends. A **DBA other than the one who scheduled it** approves or turns it down, with a note. Changing when or where it runs, its impact or its alert handling sends it back for approval; a change to the wording doesn't. Repeats keep the local clock time across daylight-saving changes.

**Alerts while it runs.** Each window chooses how alerts on its databases are handled from its start until the grace period after it ends:
- **Turn alerts off:** everything is held back. No incident opens; if the problem is still there after the grace period, the incident opens as usual.
- **Recommended:** security alerts, and critical storage and backup alerts, are sent as usual; other criticals go to the window's owner and approver only; everything else is shown in Hex as expected, with no notification.
- **My own workflow:** ordered rules of *severity* (any, critical, warning, info) and *area* (availability, performance, storage, backups, replication, security), each with an action: send to everyone as usual, send to the owner and approver only, show as expected and send nothing, or hold back. The first rule that matches decides; anything no rule matches is sent as usual.

The **safety net:** any incident still open when the window and its grace period end is sent as usual, and the run gets an outcome (*Came back healthy*, or what was still down or open). Alerts on databases outside the window aren't affected. When two windows overlap on a database, the one that tells more people wins. Every decision is logged on the window (*What the workflow decided*), incidents opened during a window say so on their timeline, and each start and end is a maintenance marker on the database's charts.

**Colours.** Red is hard maintenance (the database is down), yellow is minor maintenance (slower, read-only or no impact), and blue is releases and pushes. A window of kind *Release or push* is blue; when it finishes, Hex records it as a deployment.

**Releases and pushes as they happen** show on the calendar (blue, with an arrow) and under *Pushed in the last three weeks*. They come from deploy events: build pipelines calling `POST /api/hooks/deploy` with `Authorization: Bearer <DEPLOY_WEBHOOK_SECRET>` and `{ "database": "orders-prod", "title": "orders-api v4.13", "detail": "…" }`, finished release windows, events added by hand on a chart, and version upgrades Hex notices after a restart. The webhook is off until `DEPLOY_WEBHOOK_SECRET` is set (the Render blueprint makes one).

A run of a repeating window that falls in a blocking freeze is **skipped**: struck through on the calendar, not started, and its alert workflow doesn't apply. Its card shows the next run that will happen. A one-off window in a blocking freeze can't be approved unless it's an emergency.

**Freezes.** A freeze either **blocks** (a window that falls in it can't be approved unless it's marked an emergency, with a reason) or **warns**. It covers every database, or one region's databases; a database without a region (set under Monitored databases) is covered by every regional freeze. Hex **recommends** freezes for the regions you choose (United States, Canada, Mexico, United Kingdom, Germany, France, India):
- each public holiday, from 6 PM local time on the working day before it (and any weekend it joins) to 8 AM on the next working day, because fewer people are around if a change goes wrong;
- year-end, from the third Friday of December to the second working day of January (blocks);
- quarter-end close, the last three working days of each quarter and the first two of the next (warns).

Holidays are worked out from their rules: fixed dates, "third Monday", Easter, and each country's own rule for moving a holiday that falls on a weekend. Lunar-calendar holidays (Diwali, Eid, Lunar New Year) aren't, so add those by hand. DBAs accept or dismiss each recommendation, switch any freeze between block and warn, and add their own. Dex answers "what's planned this week?".

Code: `server/src/monitor/maintenance.js` (repeats, the workflow, freezes, the routes and the tick), `holidays.js`, `sample-maint.js`, migration `009_maintenance.sql`; web `pages/hex/Maintenance.jsx`. Tests: `server/test/11-maintenance.test.js`.

## SLOs (Monitoring › SLOs)
Each database has a **tier**, and each tier has targets over a rolling window (the defaults, editable by DBAs):

| Tier | Up | Answers within | Window |
|---|---|---|---|
| 1, business critical (orders, billing, ERP) | 99.95% of checks | 250 ms for 95% of checks | 30 days |
| 2, important (the default for a database without a tier) | 99.9% | 500 ms for 95% | 30 days |
| 3, everything else | 99.5% | 1 s for 95% | 30 days |

Every check is counted by the hour (`mon_slo_hours`): did it answer, and did it answer within the tier's time. Checks during planned maintenance are left out (a switch under *Tiers and targets* counts them instead). The **error budget** is the bad checks the target allows over a whole window. A database is *at risk* with under a quarter of a budget left or when the last week's pace uses it up within a week, and *budget used up* when it's gone. Each database shows a burn-down per objective, with the last week's pace carried forward, and bad checks per day.

**Burn-rate alerts** (starter rules, migration `010_slo.sql`): *SLO budget burning fast* when the last hour used the budget 14.4 times faster than the target allows (about 2% of a month's budget in an hour) for 5 minutes, critical; *SLO budget burning* at 6 times over six hours for 15 minutes, warning. Windows are whole hours. The burn rates are metrics, so they chart like any other. Code: `monitor/slo.js`, `sample-slo.js`; web `pages/hex/Slo.jsx`.

## Notification channels (Admin › Notification channels)
Besides the bell, alerts go to:
- **Shared destinations**, which admins add and DBAs test: **Microsoft Teams** (an Adaptive Card through a channel's Workflows webhook), **Slack** (an incoming webhook), **PagerDuty** (Events API v2: an alert triggers an incident, clearing resolves it, keyed by the Hex incident), and **webhooks** (JSON, signed with `X-Hex-Signature: sha256=HMAC(secret, "timestamp.body")` and `X-Hex-Timestamp`). Each has the lowest severity it takes, optional databases and owner group, whether it hears when an incident clears, and whether it gets security signals. Addresses and keys are encrypted with `MONITOR_KEY` and never sent back to the browser.
- **Personal channels**, which each person chooses under *Configure › Alerts and digest*: **email** (Hex's SMTP settings), **text messages** and **phone calls** (Twilio; calls only for critical alerts, at most 20 texts and calls per person an hour), each with its own lowest severity. They follow the same alert routes, personal mutes and lowest severity as the bell.

Teams, Slack and email carry **Acknowledge**, **Ask Dex** and **Open in Hex** links. Acknowledge opens the incident and asks for one click (a link alone never acknowledges anything); Ask Dex opens Dex on the incident. The links use `PUBLIC_URL`. During planned maintenance, a window's alert workflow decides first; alerts it sends to the owner and approver only also reach their email, texts and calls. Sample databases send nothing. Every delivery is in the log on that page. Twilio can be set there (encrypted) or with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`. Code: `monitor/notify.js`, migration `011_channels.sql`; web `pages/hex/Channels.jsx`.

## Weekly report (Monitoring › Weekly report)
Monday to Sunday in Hex's time zone: a headline in words; incidents (critical and warning), average time to acknowledge and to resolve, time down; releases and security signals, each against the week before; each database's SLO for the week and its budget; the longest incidents and the problems with their causes; maintenance that ran (with outcomes) and next week's, with freezes; what was pushed; storage running out within 90 days. Pick any of the last 12 weeks, or this week so far. **Print** gives a clean page. Every Monday after 7 AM the *Weekly report* job saves last week's report and sends it, by email and the bell, to everyone who chose *Send it to me every Monday*. Code: `monitor/report.js`; web `pages/hex/Weekly.jsx`.

## Governance visuals
Every Governance page opens on a visual. The three estate lists keep their table one click away (the choice is remembered per person).
- **Data quality › Scorecard:** each rule's pass rate as a dot on a 95–100% scale (so small gaps show; the scale is labelled), coloured by status with its note (for example "38 past due"), then a card per database with its rules, worst first.
- **Access and masking › Exposure:** lanes from most exposed to most protected (Open, Flagged, Restricted, Masked), each item marked as sensitive data or an admin right, with who can see it and how long since its last review. **Review age:** a bar per item against the 90-day review cycle; overdue ones are red.
- **Data activity › Timeline:** events by day, newest first, with an icon per kind. Exports and grants are flagged for a second look. Beside it, a database-by-kind matrix. Filter by kind.
- **Config drift:** *Drift by database* (how many settings each differs on, and which) and a *Drift map* (every setting on every database as a square: amber differs, blank means the engine doesn't have it), above the side-by-side table.
- **Security signals:** a ring per database showing the share of security checks that pass (red when a critical one fails) and a kind-by-database grid of signals, above the signal list. Fix advice for each check is in the database's own dialect (MySQL, SQL Server, Oracle, MongoDB, Snowflake or PostgreSQL).

Code: `web/src/pages/strata/Governance.jsx` (the three lists; dates such as "Oct 1" or "Today 1:12 PM" are read relative to today) and `web/src/pages/hex/Govern.jsx`.

## Hourly roll-ups
Every hour Hex keeps each metric's average, low and high (`mon_points_hourly`), for a year by default (`rollupDays`, an admin setting, 30 to 1,100 days). Charts for 30 days, 90 days and a year read the roll-ups, so the raw readings can still be cleared after 14 days.

## Config drift and security signals (Governance)
Every 10 minutes the collector also reads:
- **Settings:** 29 of them, such as work_mem, autovacuum, ssl and password_encryption.
- **Roles:** with their privileges and memberships.
- **The 200 largest tables:** live and dead rows, vacuum and analyze times, scans and transaction ID age.
- **The 400 largest indexes:** with their scans.

The agent reads the same.

**Config drift** puts every database's settings side by side. A value that differs from most databases of the same engine and role (PostgreSQL primaries with PostgreSQL primaries, replicas with replicas) is marked; a dash means that engine has no such setting. When a setting changes between checks, Hex adds a *Config change* event to the charts.

**Security signals:**
- **Superusers:** a new superuser, or a role becoming one (critical).
- **Roles:** a new role, a role gaining privileges, a role removed.
- **Failed sign-ins:** 10 or more in an hour, from the database log through its agent. At most one signal every 6 hours per database.
- **New client addresses:** the first connection from an address the database hasn't seen. The first day of monitoring learns the addresses.
- **Settings:** a security setting turned off, such as TLS.

Analysts and DBAs mark signals reviewed. Warnings and criticals are notified by the alert routes.

**Security checks** show, per database:
- TLS on
- SCRAM rather than MD5
- sign-ins logged
- idle transactions time out
- at most two superusers that can sign in
- no expired passwords on sign-in roles

Each failing check comes with the setting that fixes it. Unreviewed signals count towards the Governance tab's alert level.

## Find and fix faster (Monitoring › Tuning)
For one database. Analysts and DBAs only, since it shows query text.
- **Index advisor:**
  - *To add*, from the execution plans Hex holds: a full read of a big table filtered on columns becomes `CREATE INDEX CONCURRENTLY ON t (cols)`.
  - Tables read mostly by full scans.
  - *Unused* indexes: never used since statistics were reset, over 1 MB. Keys and unique indexes are never listed.
  - *Duplicate* indexes: another index starts with the same columns.
- **Vacuum and bloat:** dead-row share, last vacuum, transaction ID age and stale statistics per table, with a vacuum or analyze fix.
- **Plan changes:** every hour Hex re-plans the 5 queries using the most time on each database it connects to directly (*Plan watch* job). When a plan's shape changes, it keeps both plans with the query's speed before and after. A plan change that made the query 1.5× slower or more is notified. Each change shows both plan trees and what the new plan does, in plain words.
- **Deadlocks:** read from the log through an agent. Each one is drawn as who waited for whom, with each process's statement, plus the history and how often the same pattern repeats.
- **Waits per query:** what each query waited on in the last 6 hours to 3 days against its own week before, from the load samples. A shift of more than 20 points is flagged.
- **Dex tuning advice:** the query panel shows Dex's reading of the plan and the index to add. Dex's `tuning_advice` tool covers the same for chat.

## Automate with Dex
- **Runbooks** (Admin › Runbooks, DBAs edit):
  - Each runbook holds steps for incidents on chosen metrics. Six come built in: blocked sessions, database down, replica lag, disk nearly full, connections nearly used up, and query got slower.
  - They appear on matching open incidents, where analysts and DBAs tick steps off; each tick goes on the incident's timeline.
  - A step can offer a fix.
- **Fixes with approval** (Monitoring › Fixes):
  - **Kinds:** cancel a query, end a session, refresh statistics, vacuum a table, create an index concurrently, drop an index concurrently, rebuild an index.
  - **Asking:** an analyst or DBA asks for a fix from a runbook step, the Sessions tab (the session at the head of a blocking chain), the Tuning pages or the query panel.
  - **Safe SQL:** Hex builds the SQL itself from strict names (whole-number process IDs, plain identifiers), so nothing else can be run this way.
  - **Approval:** a DBA **other than the person who asked** approves or turns it down, with a note.
  - **Running:** Hex runs it with the database's separate **fix login** (Monitored databases › Change › Fix login), never the read-only monitoring login. On agent databases, the agent runs it with `fixUrl` from its config. With neither, it waits for someone to run it by hand and mark it done.
- **Alert routing** (Admin › Alert routing):
  - Each database can have an **owner group**: a user group.
  - **Routes** send alerts of a minimum severity, on any database or one, to the owner group or a named group, optionally adding every DBA. The defaults: owners hear warnings and worse, and DBAs hear everything critical.
  - If no route matches, every DBA is told.
  - Each person then narrows it for themselves under **Configure › Alerts and digest**: the lowest severity they hear about, and databases they mute.
  - Incidents, security signals and slower plans all go through routing. A preview shows who would hear about a given database and severity.
- **Dex daily digest:**
  - Turned on per person in Configure, with the hour, in Hex's time zone.
  - It covers the overview, what changed in the last day, open problems, slower queries (if the person's role shows query text), storage filling within 90 days, agents not reporting or out of date, and the day's security signals. Each person's digest reads Hex as that person.
  - It's kept under Configure › Daily digests and announced in notifications. **Send me one now** makes one at any time.
- **Dex incident write-ups:**
  - **When:** each resolved problem gets a write-up within the hour (*Dex incident write-ups* job), or when its page is first opened. An open problem shows a live draft.
  - **Sections:** summary, impact, timeline (incidents, deploys and changes, notes, fixes, runbook steps), root cause, how it ended, and follow-ups (repeats in the last 7 days, the deploy before it, runbook steps not done).
  - **Editing:** analysts and DBAs edit it or write it again.
- **Dex in Teams and Slack** (Admin › Teams and Slack to set up; Configure › Dex in Teams and Slack to link):
  - **Slack:** a slash command, `/dex <question>`, checked with `SLACK_SIGNING_SECRET`. The signature must match and be under 5 minutes old.
  - **Teams:** an outgoing webhook, `@Dex <question>`, checked with `TEAMS_WEBHOOK_SECRET` (an HMAC of the message).
  - **Linking:** each person links once with a one-time code (`link CODE`). Dex then answers as them and only reads.
  - Alert cards in Teams and Slack wait on the notification-channel decision.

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
- **Wave 4 and after:** 90 days of hourly history and three dashboards (NOC overview, Orders team, Alex's watchlist).
  - **Drift:** billing-pg's work_mem, inventory-pg with autovacuum and TLS off, Axis app on MD5.
  - **Security:** a superuser temp_admin on billing-pg, the scanner's daily burst of failed sign-ins, a new client on orders-prod.
  - **Tuning:** an unused 4 GB and a duplicate index on orders-prod, a missing invoices index, bloated tables, the payments lookup's plan change after the deploy, and orders-prod's deadlocks drawn from its log.
  - **Owners:** Orders team, Billing team and Warehouse IT own their databases.
  - **Fixes:** one waiting for approval, one done, one turned down.
  - **Also:** write-ups for every resolved problem, and Alex's 7 AM digest.
- **Agents:** orders-prod, orders-replica and inventory-pg are checked through sample agents (orders-db01, orders-db02, warehouse-01). These come with server readings and logs: lock timeouts, a deadlock and the archiving batch's slow updates on orders-prod, recovery conflicts on the replica, and a warehouse scanner failing to sign in to inventory-pg. The warehouse server's disk is over 90%, so its incident is already open. warehouse-01 runs an older agent version. A fourth agent, plant-historian, stopped reporting two days ago, and its config names two databases Hex doesn't monitor.
- **Live:** after loading, the simulator checks them every minute like real databases. orders-prod has a lock storm at :10 every third hour (UTC), and its replica falls behind during it. billing-pg has a slow full-table read at :35 every fourth hour, and its payments query is 2.7× slower since a deploy 20 hours ago.
- **Notifications:** samples send none and are marked "Sample". **Remove sample data** takes away everything they added (dashboards, owner groups and history included), including the orders-prod and billing-pg rows in Databases and two pipelines.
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

## Search and logs (Monitoring › Search and logs)
- **One search box** over logs, events, incidents, query text (analysts and DBAs), security signals, structure changes and job runs, with counts per kind and a chart over time. The language: every word must appear; `"a phrase"`; `-word` leaves lines out; `db:name` (or the start of a name), `level:ERROR`, `user:`, `app:`, `kind:logs`. A level, user or app only applies to logs.
- **Saved searches**: private or shared, each charted over the last week. A DBA can make one alert: it becomes a log-count rule ("more than N matching lines in M minutes") kept in step with the search.
- **Log-count rules** can also be made under Alert rules (*Compare with: matching log lines*). A starter rule counts PostgreSQL's failed sign-ins (more than 50 in 5 minutes).
- **New errors**: Hex reduces every log line to its kind of message (numbers, quoted values and ids replaced) and learns each database's usual ones over its first day. After that, an error, fatal or panic message never seen before raises *New error message* for an hour, unless someone marks it as known.
- **Top talkers**: the busiest users, applications and client addresses, from log lines over a window and the sessions open now.
- **Archive tier**: before the daily clean-up removes logs and readings past the retention period, Hex writes each whole day to storage as one gzip file of JSON lines, and removes nothing until its day is written. Storage is a folder (`HEX_ARCHIVE_DIR`), any S3-compatible bucket (`HEX_ARCHIVE_S3_*`), or compressed in Hex's own database where files don't last (Render). Archived logs are searched a month at a time; archived readings can be charted again (`/api/archive/series`). Kept seven years by default (Admin can change it).

## Running the estate
- **Auto-discovery** (Admin › Auto-discovery): a network scan tries the usual database ports on up to 4,096 addresses and asks whatever answers what it is (PostgreSQL's SSL request, MySQL's greeting, SQL Server's pre-login with its version, MongoDB's handshake; an open 1521 is "probably Oracle"). Nothing signs in. Hex runs a scan itself, or queues it for an agent inside the network. Cloud accounts read Azure subscriptions (Resource Graph: Azure SQL, managed instances, SQL on VMs, PostgreSQL and MySQL flexible servers, Cosmos DB) and AWS regions (RDS and Aurora). Their secrets are sealed like passwords. *Monitor it* adds a paused database with the address filled in; a DBA adds the read-only login.
- **Dependency-aware alerts** (Estate › Dependencies): each database can depend on others (a replica on its primary). While one it depends on is down or has a critical incident, its new incidents open but are **held**: no one is notified, the incident says why and links the cause. If a held incident is still open once the cause recovers, Hex sends it as usual. Loops are refused.
- **Synthetic checks** (Estate › Synthetic checks): one read-only statement (SELECT or WITH … SELECT; for MongoDB a ping, count or find) on a schedule, judged by rows, an expected value and a time limit, run with the monitoring login inside a read-only transaction where the engine has one. Hex runs it for databases it reaches; an agent runs it from its own site for databases in its config (`"syntheticOnly": true` for databases it doesn't otherwise check). Two failures in a row from any site raise *Synthetic check failing* (critical). On Snowflake, once an hour at most, so a warehouse isn't kept awake.
- **Versions and support** (Estate › Versions and support): each database's version and build against the vendor's dates (SQL Server 2016 to 2025 and Azure SQL, PostgreSQL 13 to 18, Oracle 19c, 21c and 26ai, MySQL 8.0 and 8.4, MariaDB 10.11 and 11.4, MongoDB 6.0 to 9.0, Snowflake), checked December 2026. A build older than the newest of the same version elsewhere in the estate is flagged. Admins can correct dates.
- **Scheduled jobs** (Estate › Scheduled jobs): SQL Agent (msdb, with `db_datareader` in msdb), pg_cron and Oracle Scheduler, read each check after the last run Hex saw; ETL tools report runs to `POST /api/hooks/job` with `JOBS_WEBHOOK_SECRET`. *Scheduled job failing* (latest run failed, in the last week) and *Scheduled job running long* (over three times its usual time and at least 10 minutes over).
- **Services and availability** (Estate › Services and availability): a service names its databases and whether it's down when any is down or only when all are. Availability comes from *Database is down* incidents; planned maintenance is left out and shown apart. Month by month, day by day, printable, against the strictest member's SLO tier.
- **Status pages** (Monitoring › Status pages): per service, internal or public (`/status/<random address>`, no sign-in, not indexed). They show the service's name, state, 90 days of uptime, planned work and updates people write. Never database names, hosts or incident detail; publicly, "degraded" appears only when someone posts it.

## Govern and share
- **Schema history** (Governance › Schema history): every hour, tables, columns and indexes, read from the catalog with the monitoring login; each change (added, dropped, changed) is kept and marked on the charts.
- **Compliance reports** (Governance › Compliance reports): SOX and PCI, for the databases tagged with them and a period. Privilege changes and who reviewed them, privileged accounts now, approved changes with who asked and who approved, structure changes, failed sign-in bursts. Findings: unreviewed privilege changes, changes approved by the person who asked, structure changes with no release the day before, too many superusers. CSV for each part (formula-safe for spreadsheets). A DBA signs off a review; the sign-off is kept.
- **Cloud cost** (Governance › Cloud cost): Azure spend from Cost Management for databases discovery matched, Snowflake from its credits at the contract price, anything else entered by hand. Hints from 30 days of hourly readings: smaller (CPU peak under 20%), bigger (over 85%), storage far larger than used, Snowflake warehouses running with nothing queuing, replicas nobody reads.
- **Mobile push** (Configure › Alerts and digest): Web Push (VAPID) to phones and browsers, critical by default. On iPhone, add Hex to the Home Screen first. Analysts and DBAs get an Acknowledge button: a signed token for that person and incident, good for 12 hours, sent by POST when the button is pressed (never by opening a link).
- **Team spaces** (Admin › Team spaces): a team is a user group; its databases are the ones it owns. Anyone can switch to a team's space (the top bar shows it): overview, incidents, search and the other lists show only that team's databases, and its own rules and boards. An admin can **restrict** a team: its members (not admins) then only ever see its databases, rules and boards, and other databases' pages answer "not found".

## Hover panel and Inteli-Board
- **Hover panel** (Live monitoring, in Cards, Hexagons and Heatmap): rest the pointer on a database (or tab to it) and a larger window opens beside it: the first four golden signals it reports over three hours (response time, load, CPU, connections, throughput…) with change markers and normal bands, its status, SLO, team and who's on call, and **Items to check** counted as Critical, Warning and Information, with the top three. Esc or moving away closes it; it's left out on narrow screens.
- **Inteli-Board** (the database page, `/hex/monDb/:id`): the same counts at the top (click one to filter), owner, on call and SLO, and an **Items to check** list on Overview gathered from everywhere Hex looks: open alerts, storage running out, SLO budget, expiry dates, late or unusual data and failing checks, failed or long jobs, unreviewed security signals (repeats merged) and failing settings, support dates and patches, plan changes, deadlocks and index advice (analysts and DBAs), structure changes and planned maintenance in the next week. Each links to its detail. `GET /api/monitor/targets/:id/intel`.

## Reliability
- **Hex health** (Admin › Monitoring setup › Hex health, DBAs): is Hex itself working? The scheduler's last round (a problem if it hasn't run for 90 seconds), checks done per minute, databases not checked in three times their interval, quiet agents, every background job with its last result (hourly and daily jobs flagged when 2.5 intervals late), alert deliveries in the last 24 hours by channel, its own database, connections, memory and versions.
- **Heartbeat**: once a minute, from its own timer (so a stalled monitoring beat can't silence it), Hex POSTs to a ping address while it's healthy. Make a heartbeat (dead man's switch) check in an outside service (a Dynatrace synthetic monitor, Healthchecks.io, Better Stack, Cronitor): it alerts when the pings stop, which is how anyone hears that Hex has stopped. With a failure address too, Hex POSTs what's wrong there when it's running but unwell; without one it holds back its ping. Set `HEX_HEARTBEAT_URL` (and `HEX_HEARTBEAT_FAIL_URL`), or an admin sets them on the page, where they're sealed like database passwords and never shown again. Https only.
- **Data freshness** (Estate › Data freshness): two more kinds of synthetic check, run the same way (read-only, from Hex or an agent). A *freshness* check returns the newest timestamp of the data you wait for; it's late when today's hasn't arrived by the due time on the due days (in Hex's time zone), or the newest row is older than a maximum age. A *volume* check returns a count (usually rows in the last hour); it's flagged when under a percentage (default 50%), or optionally over one, of the median for the same weekday and hour over the four weeks before. Rules: **Data is late** (`data_late`) and **Data volume unusual** (`data_volume_off`); these don't count as failing checks. The page charts each day's arrival time against the due line, and each hour's count against the usual.
- **On call** (Monitoring › On call): schedules rotate people daily or weekly, handing over at a local time (it stays 09:00 through daylight saving); anyone can add cover for themselves, a DBA for anyone. An **escalation policy** (one per owner group, plus a default) says who hears about an incident at or above its severity that nobody has acknowledged: steps after N minutes to whoever is on call, the next person in the rotation, a named person or a whole team. Each step runs once per incident (claimed in the database, so two Hex processes never page twice), as a bell notification and the person's own channels (email, text, call, push), and is written on the incident. Acknowledging stops it; held, expected, owner-only and sample incidents never escalate.
- **Expiry dates** (Estate › Expiry dates): hourly, with the structure read, Hex reads what expires: the TLS certificate the server presented, SQL Server certificates in master (`sys.certificates`) and SQL logins with CHECK_EXPIRATION (`LOGINPROPERTY … DaysUntilExpiration`, needs VIEW ANY DEFINITION), PostgreSQL logins with VALID UNTIL (`pg_roles`), Oracle `dba_users.expiry_date`, MySQL accounts with a password lifetime. Add the rest by hand: SFTP and PGP keys, API secrets, licences. The rule **Certificate, key or password expiring** (`expiring_soon`) counts a database's items within 14 days. Warnings go to the DBAs, admins and the owning team at 30, 14, 7 and 1 days before and on the day, each once per expiry date (a renewal starts them again).
- **Command palette**: Ctrl+K (⌘K on a Mac) anywhere, or the ⚡ button in the top bar. Jump to a page, database, open incident, saved search, service or team space; search the logs for what you typed; plan maintenance; switch light and dark; pin the sidebar. Type "ack" to acknowledge an open incident (analysts and DBAs). Everything in it is scoped like the pages are.

## The Keyring (Estate › Keyring)
A register of the SSH, PGP and certificate keys and API secrets the pipelines depend on, laid out like a password manager: a searchable list on the left, the selected key on the right.
- **Public halves only.** Paste an SSH public key (or a `known_hosts` / `ssh-keyscan` line), an armored PGP public key or a PEM certificate. Anything that looks like a private key is refused before it is read, and never logged or echoed back. API secrets are never pasted at all: Hex records where the secret is kept, when it was made and, optionally, a 16-character fingerprint worked out in the browser.
- **What Hex reads:** algorithm and size, the fingerprint (SHA256:… as `ssh-keygen -l` shows it; the PGP fingerprint; the certificate's SHA-256), the PGP user ID and expiry, the certificate's subject, issuer and dates. Each key gets a small hex-grid picture drawn from its fingerprint, so two keys can be told apart at a glance.
- **Checks on every key:** expired or expiring; rotation overdue against its policy; RSA under 2048 bits or DSA (critical), RSA 2048 (a note to move at the next rotation); a PGP key that never expires; a revoked PGP key; a self-signed certificate; the same key used for two jobs; no record of where the private half is kept; no owning team.
- **Expiry dates:** the sooner of a key's expiry and its rotation due date shows on Expiry dates (marked as from the Keyring) and gets the usual warnings at 30, 14, 7 and 1 days.
- **Pipelines:** each key can be tied to the data pipeline it protects (S/4HANA → GTP, GTP → Kyriba…). The **Pipeline map** tab draws the pipelines left to right in the order data flows, each system once, with the keys as hexagons on the line they protect, coloured by how they're doing. Lines that come back (bank statements into GTP) are drawn as a return loop under the map. The estate map's pipelines list their keys too.
- **Server keys:** for an SFTP server, give its address and where to watch it from (Hex, or an agent inside the network). Once a day Hex or the agent asks the server for its SSH host key, without signing in. If it differs from the key on record, the owners and DBAs are told once, the key turns critical and its history shows both fingerprints. A DBA can accept the new key only with a reason (who changed it and how it was confirmed); the old key is retired and points to the new one.
- **Rotate and retire:** rotating takes the new public key, carries the details across and retires the old key. Everything is kept in the key's history.
- **Generate a key** (in the browser only): SSH Ed25519 or RSA 4096 (an OpenSSH key file; add a passphrase with `ssh-keygen -p` once it's in place), PGP RSA 4096 or Ed25519/Curve25519 with a passphrase, an expiry and a revocation certificate, or a random API secret. The private half is made with the browser's own cryptography, downloaded, and forgotten when the panel closes; it is never sent to Hex. One click adds the public half (or the secret's fingerprint) to the Keyring.

## Features on and off (Admin › Features on and off)
Admins can switch off a whole top tab (Estate, Monitoring, Governance, Hex database, Admin, Your settings), a section inside one (such as Admin's Reporting), or a single page.
- **For whom:** everyone, a role (viewers, analysts, DBAs, admins) or one person. The most specific setting wins: the person's own, then the admin setting (for admins), then their Hex role, then everyone. With no setting, everything is on. For a role or a person each switch has three positions: *Same as above* (showing what that is), *On* and *Off*. Choosing a person shows which pages they end up without, and which level decided it.
- **Off means:** gone from the tabs, menus and the command palette; the page shows "switched off" if opened by its address; its own API answers 403; Dex leaves out the lookups that read it. A tab switched off hides every page in it, whatever the pages are set to.
- **What it doesn't do:** monitoring, alerts, escalation and notifications carry on. Shared lookups (databases, incidents, teams) stay open because many pages need them.
- **No lock-out:** the Admin tab, its first section and this page always stay on for admins.
- Every change is in the Activity log. Code: `server/src/core/features.js`, migration `015_features.sql`, `web/src/pages/admin/Features.jsx`.

## Who can do what
| | Viewer | Analyst | DBA / admin |
|---|---|---|---|
| Status, charts, backups and replication, incidents, rules | ✓ | ✓ | ✓ |
| Sessions, locks, query text and database logs | | ✓ | ✓ |
| Hex agents: see them and what they do | ✓ | ✓ | ✓ |
| Add agents, new tokens, switch off or remove, download | | | ✓ |
| Ask Dex (it sees what you see) | ✓ | ✓ | ✓ |
| Dashboards: make your own, share them | ✓ | ✓ | ✓ |
| Tuning; ask for fixes; tick runbook steps; review security signals; edit write-ups | | ✓ | ✓ |
| Approve fixes (not your own); runbooks; alert routing; Teams and Slack setup; change shared dashboards | | | ✓ |
| Acknowledge incidents, add notes | | ✓ | ✓ |
| Resolve and assign incidents; add or change databases and rules; check now | | | ✓ |
| How long readings are kept | | | admins |

## Adding a PostgreSQL database
1. On the database, as an admin, run the script Hex shows on the **Monitored databases** page. It creates the `hex_monitor` login with the built-in `pg_monitor` role, so the login can read statistics but not table data. For Top queries, also run `CREATE EXTENSION pg_stat_statements` (the library must be in `shared_preload_libraries`, which is the default on most cloud services).
2. Let Hex's address through the database's firewall. On Render, the outbound addresses are under the service's *Connect › Outbound* tab.
3. In Hex: **Monitored databases › Monitor a database**. Link the database to its estate row, enter its host, port, database name, login and password, then **Test connection** and **Save and start checking**.

The password is encrypted with AES-256-GCM using `MONITOR_KEY` and is never sent back to the browser. Set `MONITOR_KEY` before adding databases (the Render blueprint generates one). Without it, Hex makes a key and stores it in its own database, and Admin shows a warning. If the key changes, enter each database's password again.

## Other engines
Hex shows each engine's setup script under **Monitored databases** once you choose the engine. The login is read-only everywhere.

| Engine | Connect with | What's specific to it |
|---|---|---|
| SQL Server / Azure SQL | Host, port 1433, database, a SQL login. Azure SQL Database: the database's own user. | Batch requests a second, page life expectancy, transaction log used, Azure CPU against the service tier, Always On and geo-replication lag, backups from `msdb` (last full, differential and log, and the last 12), the database files, and SQL Server's own missing-index suggestions in Tuning. |
| Oracle | Host, port 1521, the **service name** as the database. Runs in thin mode: no Oracle client to install. | Tablespaces (counting autoextend), Data Guard apply and transport lag on a standby, RMAN history and the recovery area. Load is sampled from `v$session`, so no Diagnostics Pack licence is needed. |
| MySQL / MariaDB | Host, port 3306, database, login. | Questions a second, slow queries, temp tables on disk, top queries from `performance_schema` (MariaDB: turn it on), replica lag, the binary log. MySQL records no backups itself. |
| MongoDB | One or more hosts (`*.mongodb.net` uses SRV), the auth database and replica set under the extra settings. | Operations a second, WiredTiger cache, queued operations, replica set lag, top operations from the profiler (turn it on for slow operations). |
| Snowflake | The account identifier as the host, the user, its **private key** (key-pair sign-in) as the password, and a warehouse and role. | Warehouses with running and queued queries on every check; query history, credits and storage every 15 minutes. Only those reads use the warehouse, so a dedicated X-Small with 60-second auto-suspend runs about 4 minutes an hour. |

Each engine has its own starter alert rules (migration `008_engines.sql`), for example log over 90% full and no full backup in 26 hours on SQL Server, tablespaces over 90% and 97% on Oracle, and queued queries on Snowflake. The database page shows the charts each engine reports, its own panels (database files, tablespaces, warehouses) and its backups.

**Fixes** use each engine's own SQL: `KILL` and `UPDATE STATISTICS` on SQL Server; `KILL QUERY`, `ANALYZE TABLE` and online `ALTER TABLE … ADD INDEX` on MySQL; `ALTER SYSTEM KILL SESSION 'sid,serial'` and `DBMS_STATS` on Oracle. Hex doesn't run fixes on MongoDB or Snowflake. **Connecting** gives up after 20 seconds (`HEX_CONNECT_TIMEOUT_MS`), so a wrong port or a firewall that drops packets can't hold up a check.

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
Alerts go to the bell, to shared channels (Teams, Slack, PagerDuty, webhooks), to each person's email, text and call, and to their phones as push notifications. See *SLOs, notification channels and the weekly report* and *Mobile push* above.

## Code
- `server/src/monitor/index.js`: engines, the metric catalog, `poll`, `record`, `evaluate` (rules → incidents), the scheduler `tick` and `cleanUp`.
- `server/src/monitor/collectors/`: one collector per engine (`postgres.js`, `sqlserver.js`, `oracle.js`, `mysql.js`, `mongodb.js`, `snowflake.js`) and the shared helpers in `common.js`. Each has `connect`, `collect` and `setupSql`, and loads its driver on first use. The agent keeps identical copies in `agent/src/collectors/`; a test fails if they differ.
- `server/src/monitor/routes.js`: `/api/monitor/*`.
- `server/src/monitor/search.js`, `archive.js`, `ops-routes.js`: search and logs, the archive, and what runs after each check (log patterns, jobs, structure).
- `server/src/monitor/estate.js`: discovery, dependencies, synthetic checks, versions, jobs, services and status pages. `cloud.js`: AWS Signature Version 4, Azure sign-in, Resource Graph, Cost Management, S3-compatible storage.
- `server/src/monitor/govern.js`: schema history, compliance, cost, push. `spaces.js`: team spaces.
- `server/src/monitor/collectors/extras.js` (jobs and structure), `discover.js` (network probes) and `synthetic.js` (running a check): shared with the agent.
- `server/src/monitor/secrets.js`: password encryption.
- `server/src/monitor/channels.js`: where incident news goes.
- `server/src/monitor/insights.js` (baselines, evidence, problems and root cause) and `insights-routes.js` (load, queries and plans, problems, topology).
- `server/src/modules/generated/hex/migrations/002_monitoring.sql`: tables and the starter rules.
- `web/src/pages/hex/Monitor.jsx`, `Problems.jsx`, `Topology.jsx`, and `charts.jsx` (line charts with normal bands, the load chart, sparklines and the plan tree).
- `server/src/modules/generated/hex/migrations/003_insights.sql`: load samples, baselines, problems, query history and the anomaly rules.
- `server/src/monitor/agents.js`: the agent API (`/api/agent/*`), agent admin, host readings and logs. `agent/`: the agent itself.
- Wave 4 and after: `governance.js` (drift, security, deadlocks from logs), `tuning.js` (index advisor, plans, vacuum, waits), `rollups.js`, `automate.js` (routing, runbooks, fixes, digests, write-ups), `wave4-routes.js`, `sample-wave4.js`; `server/src/dex/chat.js` (Teams and Slack); migration `007_wave4.sql`. Web: `pages/hex/Dashboards.jsx`, `Tuning.jsx`, `Govern.jsx`, `Automate.jsx`, `Configure.jsx`.
- Tests: `server/test/04-monitor.test.js`, `05-insights.test.js`, `06-sample.test.js`, `07-agent.test.js` (the real agent end to end against a real PostgreSQL, fixes included), `08-dex.test.js`, `09-wave4.test.js` and `10-engines.test.js` (the other engines; the MySQL part runs when a MySQL or MariaDB server is at `MYSQL_TEST_HOST`, with logins `hex_monitor` and `hex_fix`). The test database monitors itself through a real `hex_monitor` login.
