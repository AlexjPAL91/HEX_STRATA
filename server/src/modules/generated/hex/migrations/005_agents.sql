-- Hex agents: small programs inside networks Hex can't reach, that check databases there with logins kept on that
-- machine, measure the host, read the database logs, and send it all to Hex with a token.
CREATE TABLE mon_agents (
  id           serial PRIMARY KEY,
  name         text NOT NULL UNIQUE,
  token_hash   text UNIQUE,                 -- sha256 of the token; the token itself is shown once
  token_hint   text NOT NULL DEFAULT '',    -- its last 4 characters, to tell tokens apart
  enabled      boolean NOT NULL DEFAULT true,
  sample       boolean NOT NULL DEFAULT false,
  note         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  last_seen    timestamptz,
  version      text,
  hostname     text,
  os           text,
  ip           text,
  started_at   timestamptz,
  reported     jsonb NOT NULL DEFAULT '{}',  -- what it says it does: databases, log files, host metrics, interval
  host         jsonb,                        -- its latest host readings
  stats        jsonb NOT NULL DEFAULT '{}'   -- reports, log lines and errors sent, and when
);

ALTER TABLE mon_targets ADD COLUMN agent_id int REFERENCES mon_agents(id) ON DELETE SET NULL;

CREATE TABLE mon_agent_activity (
  id         bigserial PRIMARY KEY,
  agent_id   int NOT NULL REFERENCES mon_agents(id) ON DELETE CASCADE,
  at         timestamptz NOT NULL DEFAULT now(),
  kind       text NOT NULL,      -- created, token, hello, error, config, host, logs
  message    text NOT NULL,
  target_id  int REFERENCES mon_targets(id) ON DELETE SET NULL
);
CREATE INDEX mon_agent_activity_agent ON mon_agent_activity (agent_id, at DESC);

-- Database log lines sent by agents: errors, warnings and slow statements.
CREATE TABLE mon_logs (
  id           bigserial PRIMARY KEY,
  target_id    int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL,
  level        text NOT NULL,       -- PANIC, FATAL, ERROR, WARNING, SLOW, LOG
  message      text NOT NULL,
  detail       text NOT NULL DEFAULT '',
  user_name    text NOT NULL DEFAULT '',
  app          text NOT NULL DEFAULT '',
  duration_ms  double precision
);
CREATE INDEX mon_logs_target ON mon_logs (target_id, at DESC);
CREATE INDEX mon_logs_at ON mon_logs (at);

-- Host rules, for databases whose agent measures the host.
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, note) VALUES
  ('Host disk nearly full', 'host_disk_pct', '>', 90, 300, 'warning', 'The disk the database lives on is over 90% full.'),
  ('Host disk full', 'host_disk_pct', '>=', 97, 60, 'critical', 'The database will stop accepting writes when the disk fills.'),
  ('Host CPU busy', 'host_cpu_pct', '>', 90, 600, 'warning', 'The server has been over 90% CPU for 10 minutes.'),
  ('Host memory nearly full', 'host_mem_pct', '>', 95, 600, 'warning', 'The server is short of memory and may start swapping.');
