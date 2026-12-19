-- A held letter handed to Action Network still needs its outcome email. Keep
-- the encrypted payload until that email goes out, like the other outcomes.
-- SQLite requires rebuilding the table to extend the notify CHECK.
CREATE TABLE held_letters_new (
  submission_id TEXT PRIMARY KEY NOT NULL,
  bioguide_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'queued', 'sending', 'notifying')),
  claim TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,
  queued_at TEXT,
  started_at TEXT,
  last_tried_at TEXT,
  notify TEXT CHECK (notify IS NULL OR notify IN ('delivered', 'expired', 'no_form', 'captcha', 'queued_an')),
  outcome_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

INSERT INTO held_letters_new SELECT * FROM held_letters;
DROP TABLE held_letters;
ALTER TABLE held_letters_new RENAME TO held_letters;

CREATE INDEX held_letters_office_idx ON held_letters (bioguide_id, state, next_try_at);
CREATE INDEX held_letters_expires_idx ON held_letters (state, expires_at);
