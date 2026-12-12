-- Strata: table catalogs for the other databases in the estate (tables, columns, keys, links), one row per database.
-- A catalog is loaded by a DBA from a query run on that database, or comes from the sample data.
CREATE TABLE strata_catalogs (
  database   text PRIMARY KEY,
  source     text NOT NULL DEFAULT 'loaded' CHECK (source IN ('loaded', 'sample')),
  tables     jsonb NOT NULL DEFAULT '[]',
  links      jsonb NOT NULL DEFAULT '[]',
  loaded_at  timestamptz NOT NULL DEFAULT now(),
  loaded_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
