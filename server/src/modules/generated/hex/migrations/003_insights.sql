-- Hex insights: database load (active session history), learned baselines, problems with root cause, query history.

-- Database load: each poll samples active sessions a few times. waits = average active sessions by what they wait on
-- ({"CPU": 1.2, "Lock": 0.4, ...}); top = the busiest query/user/app/wait combinations with their share of the load.
CREATE TABLE mon_ash (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  at         timestamptz NOT NULL,
  samples    int NOT NULL,
  load       double precision NOT NULL,
  waits      jsonb NOT NULL DEFAULT '{}',
  top        jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (target_id, at)
);
CREATE INDEX mon_ash_at ON mon_ash (at);

-- Learned normal: per metric, per hour of the week (0 = Sunday 00:00 UTC … 167), and how = -1 for all hours together.
CREATE TABLE mon_baselines (
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  metric      text NOT NULL,
  how         int NOT NULL,
  mean        double precision NOT NULL,
  sd          double precision NOT NULL,
  n           int NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_id, metric, how)
);

-- Rules can compare against the learned normal instead of a fixed value.
-- kind baseline: breach when the reading is more than `sensitivity` standard deviations above (op >) or below (op <) normal;
-- for op >, threshold is a floor the reading must also be over, so tiny values never alert.
ALTER TABLE mon_rules ADD COLUMN kind text NOT NULL DEFAULT 'threshold' CHECK (kind IN ('threshold', 'baseline'));
ALTER TABLE mon_rules ADD COLUMN sensitivity double precision NOT NULL DEFAULT 3;

-- Problems: incidents on one database that open close together are one problem, with a likely root cause.
CREATE TABLE mon_problems (
  id                serial PRIMARY KEY,
  target_id         int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  title             text NOT NULL,
  severity          text NOT NULL,
  root_incident_id  int,
  cause             text NOT NULL DEFAULT '',
  opened_at         timestamptz NOT NULL DEFAULT now(),
  last_seen         timestamptz NOT NULL DEFAULT now(),
  resolved_at       timestamptz
);
CREATE INDEX mon_problems_target ON mon_problems (target_id, opened_at DESC);
ALTER TABLE mon_incidents ADD COLUMN problem_id int REFERENCES mon_problems(id) ON DELETE SET NULL;
ALTER TABLE mon_incidents ADD COLUMN evidence jsonb;
ALTER TABLE mon_incidents ADD COLUMN kind text NOT NULL DEFAULT 'threshold';
ALTER TABLE mon_incidents ADD COLUMN normal jsonb;   -- for anomaly incidents: {lo, hi, mean} at the time it opened

-- Query history: what each query cost, in 5-minute buckets, and its text and last captured plan.
CREATE TABLE mon_queries (
  target_id   int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  queryid     text NOT NULL,
  query       text NOT NULL,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  plan        jsonb,
  plan_at     timestamptz,
  PRIMARY KEY (target_id, queryid)
);
CREATE TABLE mon_query_stats (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  queryid    text NOT NULL,
  bucket     timestamptz NOT NULL,
  calls      bigint NOT NULL DEFAULT 0,
  total_ms   double precision NOT NULL DEFAULT 0,
  rows       bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (target_id, queryid, bucket)
);
CREATE INDEX mon_query_stats_bucket ON mon_query_stats (bucket);

-- Starter anomaly rules: compared with what is normal for this database at this hour of the week.
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, kind, sensitivity, note) VALUES
  ('Unusual database load', 'db_load', '>', 0.5, 300, 'warning', 'baseline', 3, 'More sessions busy than is normal for this hour of the week.'),
  ('Unusually slow to respond', 'response_ms', '>', 100, 300, 'warning', 'baseline', 3, 'Slower than is normal for this hour of the week.'),
  ('Unusual number of connections', 'connections', '>', 5, 300, 'warning', 'baseline', 3, 'More connections than is normal for this hour of the week.'),
  ('Throughput dropped', 'tps', '<', 0, 600, 'warning', 'baseline', 3, 'Far fewer transactions than is normal for this hour of the week: is an application stuck or down?'),
  ('Unusual rollbacks', 'rollbacks_per_sec', '>', 1, 300, 'warning', 'baseline', 4, 'Many more transactions failing than normal.');
