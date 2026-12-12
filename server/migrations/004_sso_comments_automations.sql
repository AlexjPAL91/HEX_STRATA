-- Microsoft sign-in: link a person to their Entra ID object
ALTER TABLE users ADD COLUMN IF NOT EXISTS entra_oid text UNIQUE;
ALTER TABLE users ADD COLUMN auth_source text NOT NULL DEFAULT 'password' CHECK (auth_source IN ('password', 'microsoft'));
CREATE TABLE sso_states (
  state         text PRIMARY KEY,
  code_verifier text NOT NULL,
  nonce         text NOT NULL,
  return_to     text NOT NULL DEFAULT '/',
  expires_at    timestamptz NOT NULL
);

-- Comments and @mentions on any record. ref names the record, e.g. "ds:rl_rlinc#12", "cadence:task:<uuid>", "treasury:run:PR-2047"
CREATE TABLE comments (
  id         bigserial PRIMARY KEY,
  ref        text NOT NULL,
  area       text NOT NULL,
  link       text NOT NULL DEFAULT '',
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  body       text NOT NULL,
  mentions   uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at  timestamptz,
  deleted_at timestamptz
);
CREATE INDEX comments_ref ON comments(ref, created_at);

-- Files attached to any record
CREATE TABLE record_files (
  ref        text NOT NULL,
  file_id    uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  added_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref, file_id)
);

-- Automations: when something happens (and conditions match), do something
CREATE TABLE automations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  trigger     jsonb NOT NULL,
  conditions  jsonb NOT NULL DEFAULT '[]'::jsonb,
  actions     jsonb NOT NULL,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz,
  runs        integer NOT NULL DEFAULT 0
);
CREATE TABLE automation_runs (
  id            bigserial PRIMARY KEY,
  automation_id uuid NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  ref           text NOT NULL DEFAULT '',
  ok            boolean NOT NULL,
  message       text NOT NULL,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_runs_at ON automation_runs(automation_id, at DESC);
-- one daily check per rule and record, so "due soon" reminders aren't repeated
CREATE TABLE automation_seen (
  automation_id uuid NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  ref           text NOT NULL,
  day           date NOT NULL,
  PRIMARY KEY (automation_id, ref, day)
);

-- Spark conversations (kept so people can pick up where they left off; admins can purge)
CREATE TABLE spark_messages (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  body       text NOT NULL,
  page       text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX spark_user ON spark_messages(user_id, created_at DESC);
