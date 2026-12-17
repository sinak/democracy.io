-- Answers to the question on the sent page: did you use Democracy.io before the
-- December 2026 redesign, and which do you prefer? (lib/site-survey.server.ts)
--
-- Nothing here says who answered: no account, email, IP hash or message id.
-- id: random, made in the visitor's browser, so their later steps (which site they
--   prefer, a comment) update the same row instead of adding another.
-- used_old: 1 if they used the old site, 0 if this was their first time.
-- prefers: only asked of people who used the old site.
-- browser: family and OS only, e.g. "Safari on iOS".
CREATE TABLE site_survey (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  used_old INTEGER NOT NULL CHECK (used_old IN (0, 1)),
  prefers TEXT CHECK (prefers IS NULL OR prefers IN ('new', 'old', 'same')),
  comment TEXT,
  browser TEXT,
  CHECK (prefers IS NULL OR used_old = 1)
);
CREATE INDEX site_survey_created_idx ON site_survey (created_at DESC);
