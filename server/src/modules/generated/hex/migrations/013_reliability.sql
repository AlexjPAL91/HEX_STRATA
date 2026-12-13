-- Hex watching itself, data freshness, on-call and escalation, and expiry dates.

-- ---------- data freshness and volume: synthetic checks of two more kinds
-- freshness: the check returns the newest timestamp; it must be at least `due` today (after the due time) or younger than maxAgeMin
-- volume: the check returns a count; it's compared with the same weekday and hour over the last four weeks
ALTER TABLE mon_synthetics ADD COLUMN kind text NOT NULL DEFAULT 'check' CHECK (kind IN ('check', 'freshness', 'volume'));
ALTER TABLE mon_synthetics ADD COLUMN options jsonb NOT NULL DEFAULT '{}';
-- ok, fail (the query didn't work), late or off (it worked, but the data wasn't there or was unusual)
ALTER TABLE mon_synthetic_runs ADD COLUMN state text;
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, note) VALUES
  ('Data is late', 'data_late', '>', 0, 0, 'warning', 'A data freshness check found the data hadn’t arrived by its due time, or is older than allowed.'),
  ('Data volume unusual', 'data_volume_off', '>', 0, 0, 'warning', 'A volume check counted far fewer (or more) rows than the same weekday and hour usually has.'),
  ('Certificate, key or password expiring', 'expiring_soon', '>', 0, 0, 'warning', 'Something this database depends on expires within 14 days: a TLS certificate, a SQL Server certificate, or a login’s password.');

-- ---------- on-call
CREATE TABLE mon_oncall (
  id            serial PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  group_id      uuid REFERENCES user_groups(id) ON DELETE SET NULL,
  tz            text NOT NULL DEFAULT 'America/New_York',
  rotation      text NOT NULL DEFAULT 'weekly' CHECK (rotation IN ('daily', 'weekly')),
  handoff_dow   int NOT NULL DEFAULT 1 CHECK (handoff_dow BETWEEN 0 AND 6),   -- weekly: the day the shift changes (0 Sunday)
  handoff_time  text NOT NULL DEFAULT '09:00' CHECK (handoff_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  starts_on     date NOT NULL DEFAULT current_date,
  members       uuid[] NOT NULL DEFAULT '{}',   -- in rotation order
  sample        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mon_oncall_overrides (
  id           serial PRIMARY KEY,
  schedule_id  int NOT NULL REFERENCES mon_oncall(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  note         text NOT NULL DEFAULT '',
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  CHECK (ends_at > starts_at)
);
-- Who hears about an incident nobody has acknowledged, and when. A policy for an owner group wins over the default (no group).
CREATE TABLE mon_escalation (
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  group_id      uuid UNIQUE REFERENCES user_groups(id) ON DELETE CASCADE,
  schedule_id   int REFERENCES mon_oncall(id) ON DELETE SET NULL,
  min_severity  text NOT NULL DEFAULT 'critical' CHECK (min_severity IN ('critical', 'warning')),
  steps         jsonb NOT NULL DEFAULT '[]',     -- [{afterMin, to: 'oncall' | 'next' | 'user:<id>' | 'group:<id>'}]
  enabled       boolean NOT NULL DEFAULT true,
  sample        boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX mon_escalation_default ON mon_escalation ((group_id IS NULL)) WHERE group_id IS NULL;
CREATE TABLE mon_escalation_log (
  incident_id  int NOT NULL REFERENCES mon_incidents(id) ON DELETE CASCADE,
  step         int NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  notified     uuid[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (incident_id, step)
);

-- ---------- expiry dates: found by Hex (TLS certificates, SQL Server certificates, login passwords) or entered (SFTP and PGP keys…)
CREATE TABLE mon_expiries (
  id          serial PRIMARY KEY,
  key         text UNIQUE,                 -- for ones Hex finds: what it is, so the next check updates it
  kind        text NOT NULL CHECK (kind IN ('tls', 'db_cert', 'password', 'sftp_key', 'pgp_key', 'api_secret', 'licence', 'other')),
  name        text NOT NULL,
  target_id   int REFERENCES mon_targets(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('found', 'manual')),
  detail      text NOT NULL DEFAULT '',
  warn_days   int NOT NULL DEFAULT 30 CHECK (warn_days BETWEEN 1 AND 365),
  owner_group uuid REFERENCES user_groups(id) ON DELETE SET NULL,
  seen_at     timestamptz NOT NULL DEFAULT now(),
  sample      boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX mon_expiries_when ON mon_expiries (expires_at);
CREATE TABLE mon_expiry_notices (
  expiry_id   int NOT NULL REFERENCES mon_expiries(id) ON DELETE CASCADE,
  threshold   int NOT NULL,                -- 30, 14, 7, 1, 0 days
  expires_at  timestamptz NOT NULL,        -- a renewal (a new date) starts the warnings again
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (expiry_id, threshold, expires_at)
);
