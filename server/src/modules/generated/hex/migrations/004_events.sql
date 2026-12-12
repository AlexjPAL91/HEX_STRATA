-- Events: deploys, configuration changes, maintenance, restarts and notes, shown as markers on every chart.
-- No target means every database (a network change, say). source: person (added in Hex), hex (noticed by Hex), api.
CREATE TABLE mon_events (
  id          serial PRIMARY KEY,
  target_id   int REFERENCES mon_targets(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL CHECK (kind IN ('deploy', 'config', 'maintenance', 'restart', 'note')),
  title       text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  source      text NOT NULL DEFAULT 'person',
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mon_events_at ON mon_events (at);
CREATE INDEX mon_events_target ON mon_events (target_id, at);
