-- Planned maintenance: windows (one-off or repeating) that a DBA schedules and a second DBA approves, each with its own
-- alert workflow, plus change freezes (from regional holidays and the business calendar).
CREATE TABLE mon_maint (
  id               serial PRIMARY KEY,
  title            text NOT NULL,
  kind             text NOT NULL DEFAULT 'patch',      -- patch, upgrade, config, index, backup, restore_test, hardware, other
  details          text NOT NULL DEFAULT '',
  target_ids       int[] NOT NULL DEFAULT '{}',        -- monitored databases
  estate_ids       int[] NOT NULL DEFAULT '{}',        -- estate rows (databases Hex may not monitor)
  starts_at        timestamptz NOT NULL,               -- the first (or only) time it starts
  minutes          int NOT NULL CHECK (minutes BETWEEN 5 AND 10080),
  tz               text NOT NULL DEFAULT 'America/New_York',
  repeat           jsonb NOT NULL DEFAULT '{"freq":"none"}',
  impact           text NOT NULL DEFAULT 'none',       -- none, slower, read_only, downtime
  ticket           text NOT NULL DEFAULT '',
  owner_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'requested',  -- requested, approved, rejected, cancelled
  requested_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at       timestamptz,
  decision_note    text NOT NULL DEFAULT '',
  emergency        boolean NOT NULL DEFAULT false,     -- allowed inside a blocking freeze, with a reason
  emergency_reason text NOT NULL DEFAULT '',
  alerts           jsonb NOT NULL DEFAULT '{"mode":"expected"}',
  grace_min        int NOT NULL DEFAULT 30 CHECK (grace_min BETWEEN 0 AND 240),
  sample           boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mon_maint_time ON mon_maint (starts_at);

-- each time a window actually ran: when Hex noted its start, and when it released the alerts it held
CREATE TABLE mon_maint_runs (
  maint_id     int NOT NULL REFERENCES mon_maint(id) ON DELETE CASCADE,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  started_at   timestamptz,
  released_at  timestamptz,
  outcome      text,
  outcome_ok   boolean,
  PRIMARY KEY (maint_id, starts_at)
);

-- what the alert workflow decided for each alert during a window: the audit of what was held back
CREATE TABLE mon_maint_log (
  id          serial PRIMARY KEY,
  maint_id    int NOT NULL REFERENCES mon_maint(id) ON DELETE CASCADE,
  run_start   timestamptz NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  target_id   int REFERENCES mon_targets(id) ON DELETE CASCADE,
  metric      text NOT NULL,
  severity    text NOT NULL,
  area        text NOT NULL,
  action      text NOT NULL,       -- notify, owner, expected, hold
  rule        text NOT NULL DEFAULT '',
  title       text NOT NULL DEFAULT '',
  incident_id int
);
CREATE INDEX mon_maint_log_m ON mon_maint_log (maint_id, run_start);

CREATE TABLE mon_freezes (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  scope      text NOT NULL DEFAULT 'all',  -- all, region
  region     text,
  mode       text NOT NULL DEFAULT 'block', -- block, warn
  source     text NOT NULL DEFAULT 'manual', -- holiday, business, manual
  key        text UNIQUE,                    -- the recommendation it came from
  why        text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  sample     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX mon_freezes_time ON mon_freezes (starts_at, ends_at);

ALTER TABLE mon_incidents ADD COLUMN maint_id int REFERENCES mon_maint(id) ON DELETE SET NULL, ADD COLUMN maint_action text;
