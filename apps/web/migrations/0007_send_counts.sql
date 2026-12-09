-- Weekly counts of people writing, for the trend charts on topic and legislator pages
-- and "rising" topics. Kept as a small rollup so a page view never scans
-- message_submissions. The hourly cron refreshes recent weeks and rebuilds it all daily.
--
-- scope 'issue': key is message_submissions.issue_id as stored (not resolved), so
--   approving, merging or rejecting an issue moves its counts at read time.
-- scope 'rep':   key is the legislator's bioguide_id.
-- week:   the Monday the week starts on, YYYY-MM-DD (UTC).
-- people: distinct senders (batch_id); failed deliveries are left out.
-- Raw counts, including ones below the public threshold, never leave the server:
-- app/lib/trend.ts hides any period with fewer than MIN_PUBLIC_COUNT people.
CREATE TABLE send_counts (
  scope TEXT NOT NULL CHECK (scope IN ('issue', 'rep')),
  key TEXT NOT NULL,
  week TEXT NOT NULL,
  people INTEGER NOT NULL,
  PRIMARY KEY (scope, key, week)
) WITHOUT ROWID;

CREATE INDEX send_counts_week_idx ON send_counts (scope, week);
