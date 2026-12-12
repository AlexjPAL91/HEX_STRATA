-- Reporting suite: custom reports, schedules, runs and deliveries
CREATE TABLE report_custom (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  dataset    text NOT NULL,
  spec       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE report_schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('single', 'pack', 'custom')),
  target      text NOT NULL,
  freq        text NOT NULL CHECK (freq IN ('daily', 'weekly', 'monthly')),
  day         text NOT NULL DEFAULT '',
  time_of_day text NOT NULL DEFAULT '07:00',
  timezone    text NOT NULL DEFAULT 'America/New_York',
  dest_kind   text NOT NULL CHECK (dest_kind IN ('axis', 'user', 'group', 'module')),
  dest_target text NOT NULL DEFAULT '',
  format      text NOT NULL DEFAULT 'pdf' CHECK (format IN ('pdf', 'xlsx', 'csv', 'link')),
  enabled     boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_schedules_due ON report_schedules(next_run_at) WHERE enabled;

CREATE TABLE report_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  keys        text[] NOT NULL,
  name        text NOT NULL,
  area        text NOT NULL,
  trigger     text NOT NULL,
  schedule_id uuid REFERENCES report_schedules(id) ON DELETE SET NULL,
  dest_text   text NOT NULL DEFAULT '',
  format      text NOT NULL DEFAULT 'link',
  output      jsonb NOT NULL DEFAULT '[]'::jsonb,
  file_id     uuid REFERENCES files(id) ON DELETE SET NULL,
  status      text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'delivered', 'failed')),
  error       text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_runs_at ON report_runs(created_at DESC);

CREATE TABLE report_deliveries (
  run_id   uuid NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel  text NOT NULL DEFAULT 'email',
  status   text NOT NULL DEFAULT 'queued',
  sent_at  timestamptz,
  PRIMARY KEY (run_id, user_id, channel)
);

-- Import: jobs, saved column mappings
CREATE TABLE import_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id       uuid REFERENCES files(id) ON DELETE SET NULL,
  file_name     text NOT NULL,
  format        text NOT NULL,
  destination   text NOT NULL,
  options       jsonb NOT NULL DEFAULT '{}'::jsonb,
  mapping       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'imported', 'imported_with_warnings', 'failed', 'undone')),
  rows_total    integer NOT NULL DEFAULT 0,
  rows_imported integer NOT NULL DEFAULT 0,
  rows_skipped  integer NOT NULL DEFAULT 0,
  issues        jsonb NOT NULL DEFAULT '[]'::jsonb,
  undo          jsonb NOT NULL DEFAULT '{}'::jsonb,
  note          text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  undone_at     timestamptz
);
CREATE INDEX import_jobs_at ON import_jobs(created_at DESC);

CREATE TABLE import_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  format      text NOT NULL,
  destination text NOT NULL,
  mapping     jsonb NOT NULL,
  uses        integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (format, destination)
);
