-- Strata: background jobs Axis runs, and daily statistics for the Axis database itself
CREATE TABLE jobs (
  name        text PRIMARY KEY,
  description text NOT NULL DEFAULT '',
  schedule    text NOT NULL DEFAULT '',
  every_sec   integer NOT NULL DEFAULT 60,
  last_start  timestamptz,
  took_ms     integer,
  ok          boolean,
  result      text NOT NULL DEFAULT '',
  runs        bigint NOT NULL DEFAULT 0,
  failures    bigint NOT NULL DEFAULT 0
);
-- Runs worth keeping: ones that did something or failed (kept 30 days)
CREATE TABLE job_runs (
  id       bigserial PRIMARY KEY,
  job      text NOT NULL REFERENCES jobs(name) ON DELETE CASCADE,
  started  timestamptz NOT NULL,
  took_ms  integer NOT NULL,
  ok       boolean NOT NULL,
  result   text NOT NULL
);
CREATE INDEX job_runs_job ON job_runs(job, started DESC);

-- One row per table per day: live rows, writes since the server started, and size
CREATE TABLE strata_table_stats (
  day        date NOT NULL,
  tbl        text NOT NULL,
  live_rows  bigint NOT NULL,
  inserts    bigint NOT NULL,
  updates    bigint NOT NULL,
  deletes    bigint NOT NULL,
  size_bytes bigint NOT NULL,
  PRIMARY KEY (day, tbl)
);
-- One row per day for the database as a whole
CREATE TABLE strata_db_stats (
  day        date PRIMARY KEY,
  size_bytes bigint NOT NULL,
  tables     integer NOT NULL,
  rows       bigint NOT NULL
);
