-- Core area: tasks, approvals across apps, calendar, time entry, Document Vault
CREATE TABLE tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL UNIQUE,
  title        text NOT NULL,
  summary      text NOT NULL DEFAULT '',
  owner_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  from_text    text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'Axis',
  priority     text NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting', 'in_review', 'done')),
  due_at       timestamptz,
  client_due_at timestamptz,
  waiting_on   text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE task_code_seq START 1100;

CREATE TABLE approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app          text NOT NULL,
  ref          text NOT NULL DEFAULT '',
  title        text NOT NULL,
  detail       text NOT NULL DEFAULT '',
  amount       numeric(18,2),
  currency     text,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approver_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  due_at       timestamptz,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at   timestamptz,
  reason       text NOT NULL DEFAULT '',
  callback     text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approvals_pending ON approvals(approver_id) WHERE status = 'pending';

CREATE TABLE calendar_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz,
  all_day    boolean NOT NULL DEFAULT false,
  location   text NOT NULL DEFAULT '',
  calendar   text NOT NULL DEFAULT 'Axis',
  source     text NOT NULL DEFAULT 'axis',
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calendar_user_time ON calendar_events(user_id, starts_at);

CREATE TABLE time_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date  date NOT NULL,
  item       text NOT NULL,
  category   text NOT NULL DEFAULT 'Project',
  hours      numeric(5,2) NOT NULL CHECK (hours >= 0 AND hours <= 24),
  billable   boolean NOT NULL DEFAULT true,
  status     text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved')),
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE,
  name       text NOT NULL,
  doc_type   text NOT NULL DEFAULT 'Document',
  area       text NOT NULL DEFAULT 'core',
  file_id    uuid REFERENCES files(id) ON DELETE SET NULL,
  text_index text NOT NULL DEFAULT '',
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'current', 'needs_review', 'expires_soon', 'archived')),
  owner_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE document_code_seq START 4500;
CREATE INDEX documents_search ON documents USING gin (to_tsvector('simple', name || ' ' || text_index));
