-- Features on and off: a whole top tab, a section of one, or a single page, for everyone, for a role, or for one person.
-- A row is an override; no row means "the same as the level above" (person → admin → Hex role → everyone → on).
CREATE TABLE feature_rules (
  scope      text NOT NULL CHECK (scope IN ('all', 'role', 'user')),
  scope_id   text NOT NULL DEFAULT '',           -- '' for everyone; viewer | analyst | dba | admin; a user id
  key        text NOT NULL,                      -- tab:<id>, group:<area>:<label>, page:<area>:<page>
  on_off     boolean NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, scope_id, key)
);
