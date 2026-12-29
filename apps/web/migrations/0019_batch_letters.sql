-- Batch copies are never eligible for automatic retries. Keep the previous
-- Worker's inserts valid during rollout and its expiry and account sweeps on rollback.
CREATE TABLE held_letters_new (
  submission_id TEXT PRIMARY KEY NOT NULL,
  bioguide_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'queued', 'sending', 'notifying', 'captcha', 'watching', 'offered', 'missing')),
  claim TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,
  queued_at TEXT,
  started_at TEXT,
  last_tried_at TEXT,
  notify TEXT CHECK (notify IS NULL OR notify IN ('delivered', 'expired', 'no_form', 'captcha', 'queued_an', 'submitted_unconfirmed', 'offer', 'missing')),
  outcome_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  via TEXT CHECK (via IS NULL OR via = 'sender'),
  token_hash TEXT,
  resent INTEGER NOT NULL DEFAULT 0 CHECK (resent IN (0, 1))
);

INSERT INTO held_letters_new (
  submission_id, bioguide_id, payload, state, claim, attempts, next_try_at, queued_at,
  started_at, last_tried_at, notify, outcome_at, created_at, expires_at, via
)
SELECT submission_id, bioguide_id, payload, state, claim, attempts, next_try_at, queued_at,
       started_at, last_tried_at, notify, outcome_at, created_at, expires_at, via
FROM held_letters;
DROP TABLE held_letters;
ALTER TABLE held_letters_new RENAME TO held_letters;

CREATE INDEX held_letters_office_idx ON held_letters (bioguide_id, state, next_try_at);
CREATE INDEX held_letters_expires_idx ON held_letters (state, expires_at);
CREATE UNIQUE INDEX held_letters_token_idx ON held_letters (token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX held_letters_checked_idx ON held_letters (coalesce(last_tried_at, outcome_at), last_tried_at) WHERE state IN ('watching', 'offered', 'missing');
