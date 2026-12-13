-- Letters an office's contact form rejected (Phantom: "An error has occurred while
-- filling out the remote form"). They're kept so they can be sent again once the
-- form is fixed, and the sender emailed when it goes through (lib/held-letters.server.ts).
-- The message_submissions row keeps delivery_status 'error' until a resend succeeds.
--
-- payload: what Phantom needs to fill the form (name, address, email, phone, message),
--   AES-GCM encrypted with a key derived from SESSION_SECRET and bound to submission_id.
--   The row is deleted once the sender has been emailed the outcome, or they cancel.
-- state: 'waiting' for its next try; 'queued' while a resend waits in the delivery queue
--   (claim names that try, so a repeated or superseded queue message does nothing);
--   'sending' once the consumer has taken that claim; 'notifying' when the outcome
--   (notify: delivered, expired, no_form or captcha) is recorded but its email isn't sent yet.
CREATE TABLE held_letters (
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
  notify TEXT CHECK (notify IS NULL OR notify IN ('delivered', 'expired', 'no_form', 'captcha')),
  outcome_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX held_letters_office_idx ON held_letters (bioguide_id, state, next_try_at);
CREATE INDEX held_letters_expires_idx ON held_letters (state, expires_at);

-- The hourly job asks, per office with held letters, whether anyone's message got through lately.
CREATE INDEX message_submissions_office_status_idx ON message_submissions (bioguide_id, delivery_status, submitted_at);
