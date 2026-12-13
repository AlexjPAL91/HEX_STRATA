-- Wave 4, Find and fix faster, and Automate with Dex.

-- Dashboards: tiles on a 12-column grid, private to their owner or shared with everyone.
CREATE TABLE dash_dashboards (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  owner_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  shared      boolean NOT NULL DEFAULT false,
  tiles       jsonb NOT NULL DEFAULT '[]',   -- [{id, type, w, h, title, config}]
  sample      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Hourly roll-ups: a year of history without keeping every reading.
CREATE TABLE mon_points_hourly (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  metric     text NOT NULL,
  hour       timestamptz NOT NULL,
  avg        double precision NOT NULL,
  min        double precision NOT NULL,
  max        double precision NOT NULL,
  n          int NOT NULL,
  PRIMARY KEY (target_id, metric, hour)
);
CREATE INDEX mon_points_hourly_hour ON mon_points_hourly (hour);

-- Security signals: new superusers, privilege changes, failed sign-ins, new client addresses, weak settings.
CREATE TABLE mon_security (
  id          bigserial PRIMARY KEY,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL,      -- superuser, privilege, role_added, role_removed, failed_logins, new_client, setting
  severity    text NOT NULL DEFAULT 'warning',
  title       text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  data        jsonb NOT NULL DEFAULT '{}',
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX mon_security_target ON mon_security (target_id, at DESC);
CREATE TABLE mon_known_clients (
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  addr        text NOT NULL,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_id, addr)
);

-- Plan changes: when a top query's plan shape changes, with both plans and its speed before and after.
CREATE TABLE mon_plan_changes (
  id          bigserial PRIMARY KEY,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  queryid     text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  old_plan    jsonb, new_plan jsonb NOT NULL,
  old_shape   text, new_shape text NOT NULL,
  before_ms   double precision, after_ms double precision
);
CREATE INDEX mon_plan_changes_target ON mon_plan_changes (target_id, at DESC);
ALTER TABLE mon_queries ADD COLUMN plan_shape text;

-- Deadlocks, read from the database log: who waited for whom, on what, running which statements.
CREATE TABLE mon_deadlocks (
  id          bigserial PRIMARY KEY,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL,
  processes   jsonb NOT NULL,     -- [{pid, waitsFor, lock, blockedBy, query}]
  victim      int,
  raw         text NOT NULL DEFAULT ''
);
CREATE INDEX mon_deadlocks_target ON mon_deadlocks (target_id, at DESC);

-- Runbooks: the steps for a kind of alert, shown on its incidents. A step may offer a fix.
CREATE TABLE mon_runbooks (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  metrics     text[] NOT NULL DEFAULT '{}',   -- applies to incidents on these metrics
  summary     text NOT NULL DEFAULT '',
  steps       jsonb NOT NULL DEFAULT '[]',    -- [{text, fix?: kind}]
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE mon_incident_steps (
  incident_id int NOT NULL REFERENCES mon_incidents(id) ON DELETE CASCADE,
  runbook_id  int NOT NULL REFERENCES mon_runbooks(id) ON DELETE CASCADE,
  step        int NOT NULL,
  done_at     timestamptz NOT NULL DEFAULT now(),
  done_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (incident_id, runbook_id, step)
);

-- Fixes with approval: asked for by an analyst or DBA, approved by a DBA, then run by Hex or the database's agent.
CREATE TABLE mon_fixes (
  id            serial PRIMARY KEY,
  target_id     int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  kind          text NOT NULL,     -- cancel_query, end_session, analyze, vacuum, create_index, drop_index, reindex
  params        jsonb NOT NULL DEFAULT '{}',
  sql           text NOT NULL,
  reason        text NOT NULL DEFAULT '',
  incident_id   int REFERENCES mon_incidents(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'requested', -- requested, approved, rejected, running, done, failed, by_hand
  requested_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  decision_note text NOT NULL DEFAULT '',
  ran_at        timestamptz,
  result        text NOT NULL DEFAULT ''
);
CREATE INDEX mon_fixes_status ON mon_fixes (status, requested_at DESC);
-- an optional second login, allowed to make these changes; the monitoring login stays read-only
ALTER TABLE mon_targets ADD COLUMN fix_username text NOT NULL DEFAULT '';
ALTER TABLE mon_targets ADD COLUMN fix_secret text;

-- Alert routing: who hears about which databases. Owners are user groups.
ALTER TABLE mon_targets ADD COLUMN owner_group uuid REFERENCES user_groups(id) ON DELETE SET NULL;
CREATE TABLE mon_routes (
  id            serial PRIMARY KEY,
  position      int NOT NULL DEFAULT 0,
  name          text NOT NULL,
  target_ids    int[] NOT NULL DEFAULT '{}',     -- empty: any database
  min_severity  text NOT NULL DEFAULT 'warning', -- info, warning, critical
  metrics       text[] NOT NULL DEFAULT '{}',    -- empty: any metric
  group_id      uuid REFERENCES user_groups(id) ON DELETE CASCADE, -- null: the database's owner group
  also_dbas     boolean NOT NULL DEFAULT false,
  enabled       boolean NOT NULL DEFAULT true
);

-- Each person's own settings: what they hear about, and their daily digest.
CREATE TABLE mon_user_prefs (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  min_severity   text NOT NULL DEFAULT 'warning',
  muted_targets  int[] NOT NULL DEFAULT '{}',
  digest         boolean NOT NULL DEFAULT false,
  digest_hour    int NOT NULL DEFAULT 7,
  digest_scope   int[] NOT NULL DEFAULT '{}',    -- empty: every database
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Dex's daily digests and incident write-ups.
CREATE TABLE dex_digests (
  id         serial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        date NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  text       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  UNIQUE (user_id, day)
);
CREATE TABLE dex_writeups (
  problem_id  int PRIMARY KEY REFERENCES mon_problems(id) ON DELETE CASCADE,
  text        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  edited_at   timestamptz,
  edited_by   uuid REFERENCES users(id) ON DELETE SET NULL
);

-- Dex in Microsoft Teams and Slack: each person links their chat account once, with a code from Configure.
CREATE TABLE dex_chat_links (
  platform     text NOT NULL,          -- slack, teams
  external_id  text NOT NULL,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, external_id)
);
CREATE TABLE dex_link_codes (
  code        text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);

-- Starter runbooks.
INSERT INTO mon_runbooks (name, metrics, summary, steps) VALUES
('Sessions are blocked', '{blocked_sessions,longest_query_sec,longest_tx_sec}', 'One session holds a lock others need. Find it, see what it is doing, and end it only if it is safe to.',
 '[{"text":"Open Sessions and locks and find the session at the head of the blocking chain."},{"text":"Check what it is running and who owns it (user, application). An idle-in-transaction session is usually safe to end."},{"text":"Ask the application owner before ending a session that is writing."},{"text":"Cancel the blocking query, or end the session if cancelling does not free the lock.","fix":"end_session"},{"text":"Afterwards, find why it held the lock so long: a batch job, a missing commit, or a missing index."}]'),
('Database is down', '{up}', 'Hex can''t reach the database. Rule out the network and the monitoring login before assuming the server is down.',
 '[{"text":"Check the error on the incident: a timeout points at the network or firewall; an authentication error at the login."},{"text":"Check whether the applications can still reach it, and whether a maintenance window or fail-over is under way."},{"text":"Check the server itself: disk full, out of memory, or the service stopped."},{"text":"Once it is back, check replicas caught up and the WAL archive has no gap."}]'),
('Replica is falling behind', '{replication_lag_sec}', 'The replica replays changes slower than the primary makes them, or long queries on it hold replay back.',
 '[{"text":"Compare write, flush and replay lag under Backups and replication: replay lag alone means the replica is the bottleneck."},{"text":"Look for long-running queries on the replica that conflict with replay."},{"text":"Check the replica server''s disk and CPU."},{"text":"If it keeps growing, move reporting load off the replica until it has caught up."}]'),
('Disk is nearly full', '{host_disk_pct,host_disk_free_bytes,db_size_bytes}', 'The database stops accepting writes when its disk fills. Free space or grow the disk before it does.',
 '[{"text":"See the storage forecast for how fast it is growing and when it fills."},{"text":"Look for replication slots holding WAL back, and old temporary or log files."},{"text":"Vacuum the tables with the most dead rows to reclaim space for reuse.","fix":"vacuum"},{"text":"Drop indexes nobody uses (see Tuning › Index advisor).","fix":"drop_index"},{"text":"Grow the disk or move to a larger storage tier."}]'),
('Connections nearly used up', '{connections_pct,connections}', 'New connections will be refused soon. Find who holds them.',
 '[{"text":"Open Sessions and locks and group by application: one app holding most connections is the usual cause."},{"text":"End sessions that have been idle in a transaction for a long time.","fix":"end_session"},{"text":"Ask the application team to use a connection pool, or a smaller pool size."}]'),
('Query got slower', '{response_ms,db_load,cache_hit_pct}', 'A query is using more time than it used to. Check whether its plan changed and whether an index would help.',
 '[{"text":"Open Tuning › Plan changes for this database: a new plan after a deploy is the usual cause."},{"text":"Ask Dex to explain the query''s plan, and check the index advisor."},{"text":"Refresh the table''s statistics so the planner has current row counts.","fix":"analyze"},{"text":"Create the suggested index, concurrently so writes carry on.","fix":"create_index"}]');

-- Default routing: critical and warning alerts go to each database's owner group, and DBAs hear about everything critical.
INSERT INTO mon_routes (position, name, min_severity, group_id, also_dbas) VALUES
  (1, 'Owners hear about their databases', 'warning', NULL, false),
  (2, 'DBAs hear about everything critical', 'critical', NULL, true);
