-- A claim precedes its submission row and can outlive a failed write.
CREATE TABLE send_claims (
  key TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX send_claims_expires_at ON send_claims (expires_at);
