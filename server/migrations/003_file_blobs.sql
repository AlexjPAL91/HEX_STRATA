-- File contents kept in the database, for hosts without a lasting disk (Render's free plan).
-- Used when STORAGE_DRIVER=database; the disk driver leaves this table empty.
CREATE TABLE file_blobs (
  file_id uuid PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  data    bytea NOT NULL
);
