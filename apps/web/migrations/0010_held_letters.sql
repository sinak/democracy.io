-- Letters an office's contact form rejected (Phantom: "An error has occurred while
-- filling out the remote form"). They're kept so they can be sent again once the
-- form is fixed, and the sender emailed when it goes through (lib/held-letters.server.ts).
-- The message_submissions row keeps delivery_status 'error' until a resend succeeds.
--
-- payload: what Phantom needs to fill the form (name, address, email, phone, message),
--   AES-GCM encrypted with a key derived from SESSION_SECRET and bound to submission_id.
--   The row is deleted as soon as the letter is delivered or we give up (expires_at).
-- state: 'waiting' for its next try, or 'sending' while a resend is in the queue (claim
--   names that try, so a repeated queue message can't send it twice).
CREATE TABLE held_letters (
  submission_id TEXT PRIMARY KEY NOT NULL,
  bioguide_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sending')),
  claim TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,
  last_tried_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX held_letters_office_idx ON held_letters (bioguide_id, state, created_at);
CREATE INDEX held_letters_expires_idx ON held_letters (expires_at);
