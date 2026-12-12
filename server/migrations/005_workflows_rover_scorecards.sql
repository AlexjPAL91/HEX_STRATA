-- Workflows: statuses, who can move a record between them, approvals on a move, and an intake form, per table
CREATE TABLE workflows (
  dataset     text PRIMARY KEY,
  enabled     boolean NOT NULL DEFAULT true,
  states      jsonb NOT NULL,
  transitions jsonb NOT NULL,
  form        jsonb NOT NULL DEFAULT '{"enabled": false}'::jsonb,
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Moves waiting for an approval
CREATE TABLE workflow_pending (
  approval_id   uuid PRIMARY KEY,
  dataset       text NOT NULL,
  row_id        integer NOT NULL,
  transition_id text NOT NULL,
  to_state      text NOT NULL,
  requested_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  comment       text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_pending_row ON workflow_pending(dataset, row_id);

-- Rover: actions sent from phones, applied once each even if a phone sends them twice
CREATE TABLE rover_actions (
  client_id  text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action     jsonb NOT NULL,
  ok         boolean NOT NULL,
  result     text NOT NULL,
  done_at    timestamptz NOT NULL DEFAULT now()
);

-- Executive scorecards: one board per site or business unit, headline numbers from each module
CREATE TABLE scorecards (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  site       text NOT NULL DEFAULT '',
  sort       integer NOT NULL DEFAULT 0,
  metrics    jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE scorecard_snapshots (
  scorecard_id uuid NOT NULL REFERENCES scorecards(id) ON DELETE CASCADE,
  metric_key   text NOT NULL,
  day          date NOT NULL,
  value        numeric(20,4),
  PRIMARY KEY (scorecard_id, metric_key, day)
);
