-- Strata: one table per page, generated from spec.json
CREATE TABLE str_dbestate (
  id serial PRIMARY KEY,
  database text NOT NULL DEFAULT '',
  platform text NOT NULL DEFAULT '',
  runs text NOT NULL DEFAULT '',
  size text NOT NULL DEFAULT '',
  where_ text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE str_dbpipes (
  id serial PRIMARY KEY,
  pipeline text NOT NULL DEFAULT '',
  how text NOT NULL DEFAULT '',
  schedule text NOT NULL DEFAULT '',
  last_run text NOT NULL DEFAULT '',
  lag text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE str_dbbackups (
  id serial PRIMARY KEY,
  database text NOT NULL DEFAULT '',
  backup_method text NOT NULL DEFAULT '',
  last_backup text NOT NULL DEFAULT '',
  rpo_target_actual text NOT NULL DEFAULT '',
  rto_target text NOT NULL DEFAULT '',
  last_restore_test text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE str_dbquality (
  id serial PRIMARY KEY,
  rule text NOT NULL DEFAULT '',
  where_ text NOT NULL DEFAULT '',
  checks text NOT NULL DEFAULT '',
  pass_rate text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE str_dbaccess (
  id serial PRIMARY KEY,
  what text NOT NULL DEFAULT '',
  where_ text NOT NULL DEFAULT '',
  who_can_see_it text NOT NULL DEFAULT '',
  last_reviewed text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE str_dbaudit (
  id serial PRIMARY KEY,
  when_ text NOT NULL DEFAULT '',
  database text NOT NULL DEFAULT '',
  who text NOT NULL DEFAULT '',
  what_happened text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  import_job uuid REFERENCES import_jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
