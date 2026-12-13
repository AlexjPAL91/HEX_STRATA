-- Search and logs, running the estate, governing and sharing.

-- ---------- search and logs
-- Saved searches: a search kept by name, charted, and optionally turned into a log-count alert rule.
CREATE TABLE mon_searches (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  q           text NOT NULL,
  owner       uuid REFERENCES users(id) ON DELETE CASCADE,
  shared      boolean NOT NULL DEFAULT false,
  rule_id     int REFERENCES mon_rules(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Log rules count matching lines over a window; their search and window live in options.
ALTER TABLE mon_rules DROP CONSTRAINT IF EXISTS mon_rules_kind_check;
ALTER TABLE mon_rules ADD CONSTRAINT mon_rules_kind_check CHECK (kind IN ('threshold', 'baseline', 'logs'));
ALTER TABLE mon_rules ADD COLUMN options jsonb NOT NULL DEFAULT '{}';

-- Each kind of log message seen on a database (numbers and quoted values replaced), to spot ones never seen before.
CREATE TABLE mon_log_patterns (
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  fp          text NOT NULL,
  level       text NOT NULL,
  sample      text NOT NULL,
  first_seen  timestamptz NOT NULL,
  last_seen   timestamptz NOT NULL,
  seen        bigint NOT NULL DEFAULT 0,
  learning    boolean NOT NULL DEFAULT false,   -- first seen while Hex was still learning this database's usual messages
  known_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  known_at    timestamptz,
  PRIMARY KEY (target_id, fp)
);
CREATE INDEX mon_log_patterns_new ON mon_log_patterns (first_seen DESC) WHERE NOT learning;

-- Old logs and readings moved to cheap storage before they're removed: one gzip file of JSON lines per kind and day.
CREATE TABLE mon_archives (
  id          serial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('logs', 'points')),
  day         date NOT NULL,
  path        text NOT NULL,
  rows        bigint NOT NULL DEFAULT 0,
  bytes       bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, day)
);
-- where the archive lives when there's no bucket and no lasting disk (Render): compressed, about a tenth of the rows' size
CREATE TABLE mon_archive_blobs (
  key   text PRIMARY KEY,
  data  bytea NOT NULL
);

INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, kind, options, note) VALUES
  ('Failed sign-ins', 'log_matches', '>', 50, 0, 'warning', 'logs', '{"q":"level:FATAL authentication failed","windowSec":300}', 'Over 50 failed sign-ins in 5 minutes: a broken password somewhere, or someone guessing.'),
  ('New error message', 'new_errors', '>', 0, 0, 'warning', 'threshold', '{}', 'An error the database has never logged before. Stays open for an hour unless someone marks it as known.');

-- ---------- running the estate
-- What a database depends on: when one of them is down, the alerts that follow from it are held.
ALTER TABLE mon_targets ADD COLUMN depends_on int[] NOT NULL DEFAULT '{}';
ALTER TABLE mon_targets ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE mon_incidents ADD COLUMN held_by int REFERENCES mon_incidents(id) ON DELETE SET NULL;
ALTER TABLE mon_incidents ADD COLUMN held_reason text;

-- Cloud accounts Hex reads for discovery and cost. The secret is sealed like database passwords.
CREATE TABLE mon_cloud_accounts (
  id          serial PRIMARY KEY,
  provider    text NOT NULL CHECK (provider IN ('azure', 'aws')),
  name        text NOT NULL,
  tenant      text NOT NULL DEFAULT '',      -- Azure tenant id; AWS region
  scope       text NOT NULL DEFAULT '',      -- Azure subscription id; AWS account id (for display)
  client_id   text NOT NULL DEFAULT '',      -- Azure app (client) id; AWS access key id
  secret      text,
  sample      boolean NOT NULL DEFAULT false,
  last_run    timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE mon_discovery_scans (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('network', 'cloud')),
  cidrs       text[] NOT NULL DEFAULT '{}',
  ports       int[] NOT NULL DEFAULT '{}',
  account_id  int REFERENCES mon_cloud_accounts(id) ON DELETE CASCADE,
  agent_id    int REFERENCES mon_agents(id) ON DELETE CASCADE,  -- run inside that network by its agent; empty: Hex runs it
  status      text NOT NULL DEFAULT 'idle',                     -- idle, queued, running, done, failed
  started_at  timestamptz,
  finished_at timestamptz,
  found       int NOT NULL DEFAULT 0,
  error       text,
  sample      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE mon_discovered (
  id          serial PRIMARY KEY,
  scan_id     int REFERENCES mon_discovery_scans(id) ON DELETE CASCADE,
  engine      text NOT NULL,
  host        text NOT NULL,
  port        int,
  name        text NOT NULL DEFAULT '',
  version     text NOT NULL DEFAULT '',
  where_      text NOT NULL DEFAULT '',
  detail      jsonb NOT NULL DEFAULT '{}',
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  target_id   int REFERENCES mon_targets(id) ON DELETE SET NULL,
  dismissed   boolean NOT NULL DEFAULT false,
  UNIQUE (engine, host, port, name)
);

-- Synthetic checks: a known read-only query on a schedule, from Hex and from agents in other sites.
CREATE TABLE mon_synthetics (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  sql         text NOT NULL,
  expect      jsonb NOT NULL DEFAULT '{}',   -- {minRows, equals, maxMs}
  every_sec   int NOT NULL DEFAULT 300 CHECK (every_sec BETWEEN 60 AND 86400),
  sites       text[] NOT NULL DEFAULT '{hex}',   -- 'hex' and/or 'agent:<id>'
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE mon_synthetic_runs (
  id          bigserial PRIMARY KEY,
  check_id    int NOT NULL REFERENCES mon_synthetics(id) ON DELETE CASCADE,
  site        text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  ok          boolean NOT NULL,
  ms          double precision,
  value       text,
  error       text
);
CREATE INDEX mon_synthetic_runs_check ON mon_synthetic_runs (check_id, site, at DESC);

-- Support dates per engine and major version. Hex ships the vendors' published dates; admins can correct them.
CREATE TABLE mon_lifecycle (
  engine          text NOT NULL,
  major           text NOT NULL,
  name            text NOT NULL,
  released        date,
  mainstream_end  date,
  extended_end    date,
  note            text NOT NULL DEFAULT '',
  source          text NOT NULL DEFAULT '',
  edited_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (engine, major)
);
INSERT INTO mon_lifecycle (engine, major, name, released, mainstream_end, extended_end, note, source) VALUES
  ('sqlserver', '17', 'SQL Server 2025', '2025-11-18', '2031-01-06', '2036-01-06', 'Newest release.', 'https://learn.microsoft.com/lifecycle/products/sql-server-2025'),
  ('sqlserver', '16', 'SQL Server 2022', '2022-11-16', '2028-01-11', '2033-01-11', '', 'https://learn.microsoft.com/lifecycle/products/sql-server-2022'),
  ('sqlserver', '15', 'SQL Server 2019', '2019-11-04', '2025-02-28', '2030-01-08', 'Security fixes only.', 'https://learn.microsoft.com/lifecycle/products/sql-server-2019'),
  ('sqlserver', '14', 'SQL Server 2017', '2017-09-29', '2022-10-11', '2027-10-12', 'Security fixes only.', 'https://learn.microsoft.com/lifecycle/products/sql-server-2017'),
  ('sqlserver', '13', 'SQL Server 2016', '2016-06-01', '2021-07-13', '2026-07-14', 'Out of support unless you buy Extended Security Updates.', 'https://learn.microsoft.com/lifecycle/products/sql-server-2016'),
  ('sqlserver', 'azure', 'Azure SQL Database', NULL, NULL, NULL, 'Always the current version; Microsoft patches it.', 'https://learn.microsoft.com/azure/azure-sql/database/sql-database-paas-overview'),
  ('postgres', '18', 'PostgreSQL 18', '2025-09-25', '2030-11-14', '2030-11-14', 'Five years of minor releases; no extended phase.', 'https://www.postgresql.org/support/versioning/'),
  ('postgres', '17', 'PostgreSQL 17', '2024-09-26', '2029-11-08', '2029-11-08', '', 'https://www.postgresql.org/support/versioning/'),
  ('postgres', '16', 'PostgreSQL 16', '2023-09-14', '2028-11-09', '2028-11-09', '', 'https://www.postgresql.org/support/versioning/'),
  ('postgres', '15', 'PostgreSQL 15', '2022-10-13', '2027-11-11', '2027-11-11', '', 'https://www.postgresql.org/support/versioning/'),
  ('postgres', '14', 'PostgreSQL 14', '2021-09-30', '2026-11-12', '2026-11-12', '', 'https://www.postgresql.org/support/versioning/'),
  ('postgres', '13', 'PostgreSQL 13', '2020-09-24', '2025-11-13', '2025-11-13', '', 'https://www.postgresql.org/support/versioning/'),
  ('oracle', '26', 'Oracle AI Database 26ai', NULL, '2031-12-31', NULL, 'Long-term release (was 23ai). Extended Support dates not announced.', 'https://www.oracle.com/support/lifetime-support/'),
  ('oracle', '23', 'Oracle Database 23ai', '2024-05-02', '2031-12-31', NULL, 'Renamed 26ai; the same support dates.', 'https://www.oracle.com/support/lifetime-support/'),
  ('oracle', '21', 'Oracle Database 21c', '2021-08-13', '2027-07-31', NULL, 'Innovation release: no Extended Support.', 'https://www.oracle.com/support/lifetime-support/'),
  ('oracle', '19', 'Oracle Database 19c', '2019-04-25', '2029-12-31', '2032-12-31', 'Long-term release; Extended Support is paid.', 'https://www.oracle.com/support/lifetime-support/'),
  ('mysql', '8.4', 'MySQL 8.4 LTS', '2024-04-30', '2029-04-30', '2032-04-30', '', 'https://www.oracle.com/support/lifetime-support/'),
  ('mysql', '8.0', 'MySQL 8.0', '2018-04-19', '2023-04-30', '2026-04-30', '', 'https://www.oracle.com/support/lifetime-support/'),
  ('mysql', 'mariadb-11.4', 'MariaDB 11.4 LTS', '2024-05-29', '2029-05-29', '2029-05-29', '', 'https://mariadb.org/about/#maintenance-policy'),
  ('mysql', 'mariadb-10.11', 'MariaDB 10.11 LTS', '2023-02-16', '2028-02-16', '2028-02-16', '', 'https://mariadb.org/about/#maintenance-policy'),
  ('mongodb', '9.0', 'MongoDB 9.0', NULL, '2031-10-31', '2031-10-31', '', 'https://www.mongodb.com/legal/support-policy/lifecycles'),
  ('mongodb', '8.0', 'MongoDB 8.0', '2024-10-02', '2029-10-31', '2029-10-31', '', 'https://www.mongodb.com/legal/support-policy/lifecycles'),
  ('mongodb', '7.0', 'MongoDB 7.0', '2023-08-15', '2027-08-31', '2027-08-31', '', 'https://www.mongodb.com/legal/support-policy/lifecycles'),
  ('mongodb', '6.0', 'MongoDB 6.0', '2022-07-19', '2025-07-31', '2025-07-31', '', 'https://www.mongodb.com/legal/support-policy/lifecycles'),
  ('snowflake', 'cloud', 'Snowflake', NULL, NULL, NULL, 'Always the current version; Snowflake updates it weekly.', 'https://docs.snowflake.com/en/release-notes/intro');

-- Scheduled jobs: SQL Agent, pg_cron, Oracle Scheduler, and ETL tools that report their runs to Hex.
CREATE TABLE mon_jobs (
  id          serial PRIMARY KEY,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  source      text NOT NULL,      -- sqlagent, pg_cron, oracle, push
  name        text NOT NULL,
  schedule    text NOT NULL DEFAULT '',
  enabled     boolean NOT NULL DEFAULT true,
  owner       text NOT NULL DEFAULT '',
  next_run    timestamptz,
  last_seen   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (target_id, source, name)
);
CREATE TABLE mon_job_runs (
  id           bigserial PRIMARY KEY,
  job_id       int NOT NULL REFERENCES mon_jobs(id) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  status       text NOT NULL CHECK (status IN ('succeeded', 'failed', 'running', 'cancelled')),
  duration_sec double precision,
  message      text NOT NULL DEFAULT '',
  UNIQUE (job_id, started_at)
);
CREATE INDEX mon_job_runs_job ON mon_job_runs (job_id, started_at DESC);
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, note) VALUES
  ('Scheduled job failing', 'jobs_failing', '>', 0, 0, 'warning', 'A job’s latest run failed: SQL Agent, pg_cron, Oracle Scheduler or an ETL tool.'),
  ('Scheduled job running long', 'jobs_long', '>', 0, 0, 'warning', 'A job has been running more than three times as long as it usually takes.'),
  ('Synthetic check failing', 'synthetic_failures', '>=', 2, 0, 'critical', 'A synthetic check failed twice in a row from at least one site.');

-- Business services: the databases behind a service people use, for availability reports and the status page.
CREATE TABLE mon_services (
  id           serial PRIMARY KEY,
  name         text NOT NULL UNIQUE,
  about        text NOT NULL DEFAULT '',
  target_ids   int[] NOT NULL DEFAULT '{}',
  needs        text NOT NULL DEFAULT 'all' CHECK (needs IN ('all', 'any')),  -- all: down if any is down; any: down only if all are
  owner_group  uuid REFERENCES user_groups(id) ON DELETE SET NULL,
  status_page  text NOT NULL DEFAULT 'off' CHECK (status_page IN ('off', 'internal', 'public')),
  slug         text UNIQUE,     -- the public page's address
  sample       boolean NOT NULL DEFAULT false,
  position     int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- What people outside the DBA team are told: written by a person, never generated from internal incident detail.
CREATE TABLE mon_status_updates (
  id          serial PRIMARY KEY,
  service_id  int NOT NULL REFERENCES mon_services(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  state       text NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved', 'maintenance')),
  impact      text NOT NULL DEFAULT 'degraded' CHECK (impact IN ('none', 'degraded', 'outage', 'maintenance')),
  text        text NOT NULL,
  by_user     uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX mon_status_updates_service ON mon_status_updates (service_id, at DESC);

-- ---------- govern and share
CREATE TABLE mon_schema_changes (
  id          bigserial PRIMARY KEY,
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL,
  kind        text NOT NULL,     -- table_added, table_dropped, column_added, column_dropped, column_changed, index_added, index_dropped
  object      text NOT NULL,
  detail      text NOT NULL DEFAULT ''
);
CREATE INDEX mon_schema_changes_target ON mon_schema_changes (target_id, at DESC);
ALTER TABLE mon_events DROP CONSTRAINT IF EXISTS mon_events_kind_check;
ALTER TABLE mon_events ADD CONSTRAINT mon_events_kind_check CHECK (kind IN ('deploy', 'config', 'maintenance', 'restart', 'note', 'schema'));

CREATE TABLE mon_compliance_reviews (
  id          serial PRIMARY KEY,
  framework   text NOT NULL,        -- SOX, PCI
  period_from date NOT NULL,
  period_to   date NOT NULL,
  target_ids  int[] NOT NULL,
  summary     jsonb NOT NULL DEFAULT '{}',
  note        text NOT NULL DEFAULT '',
  signed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  signed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mon_costs (
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  month       date NOT NULL,
  source      text NOT NULL,       -- azure, snowflake, manual
  amount      numeric(14, 2) NOT NULL,
  currency    text NOT NULL DEFAULT 'USD',
  detail      text NOT NULL DEFAULT '',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_id, month, source)
);

-- Phones and browsers that get critical alerts as push notifications.
CREATE TABLE mon_push_subs (
  id          serial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  label       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok     timestamptz,
  failures    int NOT NULL DEFAULT 0
);

-- Team spaces: a group's own databases (owner_group), rules and dashboards. A restricted team sees only its own.
CREATE TABLE mon_teams (
  group_id    uuid PRIMARY KEY REFERENCES user_groups(id) ON DELETE CASCADE,
  restricted  boolean NOT NULL DEFAULT false,
  colour      text NOT NULL DEFAULT '',
  about       text NOT NULL DEFAULT ''
);
ALTER TABLE mon_rules ADD COLUMN team_id uuid REFERENCES user_groups(id) ON DELETE CASCADE;
ALTER TABLE dash_dashboards ADD COLUMN team_id uuid REFERENCES user_groups(id) ON DELETE SET NULL;
ALTER TABLE mon_user_prefs ADD COLUMN space uuid REFERENCES user_groups(id) ON DELETE SET NULL;
ALTER TABLE mon_user_prefs ADD COLUMN push_min text NOT NULL DEFAULT 'critical';
