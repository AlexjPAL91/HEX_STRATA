-- Hex monitoring: databases Hex connects to, the metrics it collects, alert rules and incidents.

-- A monitored database. Linked to a row in Hex › Databases where there is one.
-- The password is encrypted with AES-256-GCM (see src/monitor/secrets.js) and never sent back to the browser.
CREATE TABLE mon_targets (
  id            serial PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  estate_id     int REFERENCES str_dbestate(id) ON DELETE SET NULL,
  engine        text NOT NULL DEFAULT 'postgres',        -- postgres (sqlserver, oracle, mysql, mongodb, snowflake to come)
  mode          text NOT NULL DEFAULT 'direct',          -- direct: Hex connects; agent: a Hex agent inside the network sends the metrics
  host          text NOT NULL DEFAULT '',
  port          int,
  dbname        text NOT NULL DEFAULT '',
  username      text NOT NULL DEFAULT '',
  secret        text,                                     -- iv.tag.ciphertext, base64
  ssl           text NOT NULL DEFAULT 'prefer',          -- disable, prefer, require, verify
  options       jsonb NOT NULL DEFAULT '{}',
  interval_sec  int NOT NULL DEFAULT 60 CHECK (interval_sec BETWEEN 15 AND 3600),
  enabled       boolean NOT NULL DEFAULT true,
  state         text NOT NULL DEFAULT 'unknown',         -- unknown, up, down
  last_poll     timestamptz,
  last_ok       timestamptz,
  last_error    text,
  took_ms       int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL
);

-- One number per metric per poll. Kept for monitor.retention_days (14 by default).
CREATE TABLE mon_points (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  metric     text NOT NULL,
  at         timestamptz NOT NULL,
  value      double precision,
  PRIMARY KEY (target_id, metric, at)
);
CREATE INDEX mon_points_at ON mon_points (at);

-- The latest of each kind of detail: info, sessions, locks, queries, replication, backups.
-- prev holds the counters the next poll needs to work out rates (pg_stat_database, pg_stat_statements).
CREATE TABLE mon_snapshots (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  data       jsonb NOT NULL DEFAULT '{}',
  prev       jsonb,
  PRIMARY KEY (target_id, kind)
);

-- Alert rules: when a metric crosses a threshold for long enough, an incident opens.
-- No target means every monitored database; no engine means every engine.
CREATE TABLE mon_rules (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  metric      text NOT NULL,
  op          text NOT NULL CHECK (op IN ('>', '>=', '<', '<=')),
  threshold   double precision NOT NULL,
  for_sec     int NOT NULL DEFAULT 0 CHECK (for_sec >= 0),
  severity    text NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'warning', 'info')),
  target_id   int REFERENCES mon_targets(id) ON DELETE CASCADE,
  engine      text,
  enabled     boolean NOT NULL DEFAULT true,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL
);

-- When a rule started breaching on a database (cleared as soon as it stops).
CREATE TABLE mon_rule_state (
  rule_id    int NOT NULL REFERENCES mon_rules(id) ON DELETE CASCADE,
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  since      timestamptz NOT NULL,
  PRIMARY KEY (rule_id, target_id)
);

CREATE TABLE mon_incidents (
  id           serial PRIMARY KEY,
  rule_id      int REFERENCES mon_rules(id) ON DELETE SET NULL,
  target_id    int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  title        text NOT NULL,
  metric       text NOT NULL,
  severity     text NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  value        double precision,
  peak         double precision,
  threshold    double precision,
  op           text,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  ack_at       timestamptz,
  ack_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_to  uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at  timestamptz,
  resolved_by  uuid REFERENCES users(id) ON DELETE SET NULL   -- empty when it cleared by itself
);
-- one live incident per rule and database
CREATE UNIQUE INDEX mon_incidents_live ON mon_incidents (rule_id, target_id) WHERE status <> 'resolved';
CREATE INDEX mon_incidents_target ON mon_incidents (target_id, opened_at DESC);

CREATE TABLE mon_incident_events (
  id           serial PRIMARY KEY,
  incident_id  int NOT NULL REFERENCES mon_incidents(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL DEFAULT now(),
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  kind         text NOT NULL,   -- opened, acknowledged, assigned, note, resolved, cleared, reopened
  text         text NOT NULL DEFAULT ''
);
CREATE INDEX mon_incident_events_inc ON mon_incident_events (incident_id, at);

-- Starter rules for PostgreSQL and for every engine. Change or switch them off in Hex › Alert rules.
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, engine, note) VALUES
  ('Database is down', 'up', '<', 1, 0, 'critical', NULL, 'Hex could not connect or run its checks.'),
  ('Slow to respond', 'response_ms', '>', 2000, 300, 'warning', NULL, 'The monitoring checks took over 2 seconds for 5 minutes.'),
  ('Connections nearly full', 'connections_pct', '>', 85, 300, 'warning', NULL, 'Over 85% of the allowed connections in use for 5 minutes.'),
  ('Connections full', 'connections_pct', '>=', 98, 60, 'critical', NULL, 'New connections are about to be refused.'),
  ('Long-running query', 'longest_query_sec', '>', 900, 0, 'warning', NULL, 'A query has been running for more than 15 minutes.'),
  ('Sessions blocked', 'blocked_sessions', '>', 0, 180, 'warning', NULL, 'Sessions have been waiting on another session''s locks for 3 minutes.'),
  ('Idle in transaction', 'idle_in_tx_sec', '>', 1800, 0, 'warning', 'postgres', 'A session has held a transaction open, doing nothing, for 30 minutes. It holds locks and stops clean-up.'),
  ('Deadlocks', 'deadlocks', '>', 0, 0, 'warning', NULL, 'The database had to kill a transaction to break a deadlock.'),
  ('Replication lag', 'replication_lag_sec', '>', 300, 120, 'critical', NULL, 'A replica is more than 5 minutes behind.'),
  ('WAL archiving behind', 'archive_age_sec', '>', 3600, 0, 'warning', 'postgres', 'No WAL file archived for an hour while archiving is on: point-in-time recovery is at risk.'),
  ('WAL archiving failing', 'archive_failures', '>', 0, 0, 'critical', 'postgres', 'WAL files are failing to archive.'),
  ('Cache hit ratio low', 'cache_hit_pct', '<', 90, 900, 'warning', NULL, 'Under 90% of reads came from memory for 15 minutes.'),
  ('Transaction ID wraparound', 'xid_age_pct', '>', 50, 0, 'warning', 'postgres', 'Half way to transaction ID wraparound. Make sure autovacuum keeps up.');
