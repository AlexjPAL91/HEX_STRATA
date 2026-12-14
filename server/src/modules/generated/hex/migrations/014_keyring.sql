-- The Keyring: a register of the SSH, PGP and certificate keys and API secrets that the estate depends on.
-- Only public halves and fingerprints are kept here. The private halves live where the register says (a key vault,
-- the SFTP server, the bank's portal); Hex refuses to store one.
CREATE TABLE mon_keys (
  id             serial PRIMARY KEY,
  name           text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('ssh_user', 'ssh_host', 'pgp', 'x509', 'api_secret')),
  algorithm      text NOT NULL DEFAULT '',          -- Ed25519, RSA, ECDSA P-256, DSA…
  bits           int,
  fingerprint    text,                              -- SHA256:… (SSH), 40 hex (PGP), SHA-256 (certificate), a short hash (API secret)
  public_key     text,                              -- the public half as given; never a private key
  subject        text NOT NULL DEFAULT '',          -- PGP user ID, certificate subject, SSH comment
  issuer         text NOT NULL DEFAULT '',
  purpose        text NOT NULL DEFAULT '',          -- what it protects: "ERP payment files to the GTP SFTP drop"
  counterparty   text NOT NULL DEFAULT '',          -- Kyriba, a bank, an ERP team
  kept_in        text NOT NULL DEFAULT '',          -- where the private half lives
  runbook        text NOT NULL DEFAULT '',          -- how to rotate it (a link or steps)
  target_id      int REFERENCES mon_targets(id) ON DELETE SET NULL,
  pipe_id        int REFERENCES str_dbpipes(id) ON DELETE SET NULL,  -- the data pipeline it protects (ERP → GTP, GTP → Kyriba…)
  owner_group    uuid REFERENCES user_groups(id) ON DELETE SET NULL,
  key_created_at timestamptz,
  expires_at     timestamptz,
  rotate_days    int CHECK (rotate_days BETWEEN 30 AND 3650),   -- no policy when null
  rotated_at     timestamptz NOT NULL DEFAULT now(),
  warn_days      int NOT NULL DEFAULT 30 CHECK (warn_days BETWEEN 1 AND 365),
  -- server host keys: where to look, and from where ('hex', or 'agent:<id>' for one inside the network)
  host           text,
  port           int CHECK (port BETWEEN 1 AND 65535),
  check_from     text,
  check_asked    boolean NOT NULL DEFAULT false,
  observed_fp    text,
  observed_key   text,
  observed_at    timestamptz,
  observed_from  text,
  observed_error text,
  retired_at     timestamptz,
  retired_why    text NOT NULL DEFAULT '',
  replaced_by    int REFERENCES mon_keys(id) ON DELETE SET NULL,
  notes          text NOT NULL DEFAULT '',
  sample         boolean NOT NULL DEFAULT false,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mon_keys_fp ON mon_keys (fingerprint) WHERE retired_at IS NULL;

CREATE TABLE mon_key_events (
  id      serial PRIMARY KEY,
  key_id  int NOT NULL REFERENCES mon_keys(id) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  kind    text NOT NULL,    -- added, changed, rotated, retired, matched, mismatch, check_failed, accepted
  detail  text NOT NULL DEFAULT '',
  by_user uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX mon_key_events_key ON mon_key_events (key_id, at DESC);

-- a key's expiry or rotation date shows on Expiry dates too, and gets the same warnings
ALTER TABLE mon_expiries DROP CONSTRAINT mon_expiries_source_check;
ALTER TABLE mon_expiries ADD CONSTRAINT mon_expiries_source_check CHECK (source IN ('found', 'manual', 'keyring'));
