-- Daily counts of people writing, for the trend charts on topic and legislator pages
-- and "rising" topics. Kept as a small rollup so a page view never scans
-- message_submissions. The hourly cron refreshes recent days and rebuilds it all daily.
--
-- scope 'issue': key is message_submissions.issue_id as stored (not resolved), so
--   approving, merging or rejecting an issue moves its counts at read time.
-- scope 'rep':   key is the legislator's bioguide_id.
-- day:    UTC date, YYYY-MM-DD.
-- people: distinct sends (batch_id). Failed and never-sent (captcha) messages are left out.
-- Raw counts never leave the server: app/lib/trend.ts rounds them and hides anything
-- under MIN_PUBLIC_COUNT before a page gets them.
CREATE TABLE send_counts (
  scope TEXT NOT NULL CHECK (scope IN ('issue', 'rep')),
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  people INTEGER NOT NULL,
  PRIMARY KEY (scope, key, day)
) WITHOUT ROWID;

CREATE INDEX send_counts_day_idx ON send_counts (scope, day);

-- Rebuild bookkeeping: 'full_rebuild' is 'pending' while a full rebuild is unfinished,
-- so an interrupted one is retried the next hour instead of waiting a day.
CREATE TABLE send_counts_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);
