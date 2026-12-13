-- SLOs: each check counted per hour (did it answer; did it answer within the tier's response time),
-- so availability and latency over 30 days, error budgets and burn rates come straight from these totals.
CREATE TABLE mon_slo_hours (
  target_id  int NOT NULL REFERENCES mon_targets(id) ON DELETE CASCADE,
  hour       timestamptz NOT NULL,
  total      int NOT NULL DEFAULT 0,   -- checks that count
  good_up    int NOT NULL DEFAULT 0,   -- answered
  good_fast  int NOT NULL DEFAULT 0,   -- answered within the tier's response time
  excluded   int NOT NULL DEFAULT 0,   -- during planned maintenance, left out
  PRIMARY KEY (target_id, hour)
);

-- burn rate: how fast the error budget is going, as a multiple of the pace that would use it up exactly over the window.
-- 14.4 for an hour uses 2% of a 30-day budget; 6 for six hours uses 5% (the usual multi-window rules).
INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, note) VALUES
  ('SLO budget burning fast', 'slo_burn_1h', '>', 14.4, 300, 'critical', 'The last hour used the error budget 14 times faster than the SLO allows: about 2% of the month’s budget in an hour.'),
  ('SLO budget burning', 'slo_burn_6h', '>', 6, 900, 'warning', 'The last six hours used the error budget 6 times faster than the SLO allows: about 5% of the month’s budget.');
