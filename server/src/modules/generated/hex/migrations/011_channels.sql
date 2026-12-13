-- Notification channels besides the bell: shared destinations (Microsoft Teams, Slack, webhooks, PagerDuty) and
-- personal ones (email, text message, phone call), with a log of every delivery.
CREATE TABLE mon_channels (
  id           serial PRIMARY KEY,
  kind         text NOT NULL,                 -- teams, slack, webhook, pagerduty
  name         text NOT NULL,
  secret       text NOT NULL,                 -- the URL, signing secret or routing key, encrypted like database passwords
  hint         text NOT NULL DEFAULT '',      -- what's safe to show: the host, the last characters
  min_severity text NOT NULL DEFAULT 'warning',
  target_ids   int[] NOT NULL DEFAULT '{}',   -- empty: every database
  group_id     uuid REFERENCES user_groups(id) ON DELETE SET NULL, -- only databases this group owns
  on_clear     boolean NOT NULL DEFAULT true, -- also say when an incident clears
  security     boolean NOT NULL DEFAULT true, -- also security signals
  enabled      boolean NOT NULL DEFAULT true,
  last_ok_at   timestamptz,
  last_error   text,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE mon_user_prefs
  ADD COLUMN email_on   boolean NOT NULL DEFAULT false,
  ADD COLUMN email_min  text NOT NULL DEFAULT 'critical',
  ADD COLUMN phone      text NOT NULL DEFAULT '',
  ADD COLUMN sms_on     boolean NOT NULL DEFAULT false,
  ADD COLUMN sms_min    text NOT NULL DEFAULT 'critical',
  ADD COLUMN call_on    boolean NOT NULL DEFAULT false;  -- a phone call for critical alerts only

CREATE TABLE mon_deliveries (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  channel     text NOT NULL,                  -- email, sms, call, teams, slack, webhook, pagerduty
  channel_id  int REFERENCES mon_channels(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,
  incident_id int,
  event       text NOT NULL,                  -- opened, cleared, security, test, report
  title       text NOT NULL DEFAULT '',
  status      text NOT NULL,                  -- sent, failed, logged (no provider set up), skipped
  error       text
);
CREATE INDEX mon_deliveries_at ON mon_deliveries (at DESC);
CREATE INDEX mon_deliveries_user ON mon_deliveries (user_id, channel, at DESC);

-- the weekly report: saved each Monday, and who asked for it
CREATE TABLE mon_reports (
  week_start timestamptz PRIMARY KEY,
  data       jsonb NOT NULL,
  built_at   timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
ALTER TABLE mon_user_prefs ADD COLUMN weekly boolean NOT NULL DEFAULT false;
