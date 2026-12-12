-- Settings for the whole app, kept as one JSON value per key (Strata's look: brand, estate map, table map, dashboard).
CREATE TABLE app_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL
);

-- an app group can follow a Microsoft Entra security group; each session records how it was started
ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS entra_group_id text UNIQUE;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'password';
