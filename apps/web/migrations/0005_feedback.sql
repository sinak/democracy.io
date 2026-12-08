-- Feedback, error tracking and broken-form detection.
-- Everything here is private. The hourly job redacts and files items as issues
-- in a private GitHub repo, where a scheduled AI session picks them up.

-- What people tell us: problems, ideas, anything else.
CREATE TABLE feedback (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  kind TEXT NOT NULL CHECK (kind IN ('problem', 'idea', 'other')),
  message TEXT NOT NULL,
  -- Path of the page they were on (no query string).
  page TEXT,
  -- Only if they asked for a reply. Never sent to GitHub.
  reply_email TEXT,
  user_id TEXT,
  ip_hash TEXT,
  -- Browser family and OS only, e.g. "Safari on iOS".
  browser TEXT,
  -- Small JSON blob the page attaches, e.g. which offices failed.
  context TEXT,
  -- new: waiting for triage; filed: on GitHub; not_filed: a question, thanks, or
  -- something the AI couldn't classify; spam; archived: an admin dealt with it.
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'filed', 'not_filed', 'spam', 'archived')),
  -- AI-written, with personal details removed; this is what reaches GitHub.
  summary TEXT,
  category TEXT,
  github_issue INTEGER,
  triaged_at TEXT
);
CREATE INDEX feedback_status_idx ON feedback (status, created_at);

-- Errors from browsers and the Worker, grouped by fingerprint.
CREATE TABLE error_groups (
  fingerprint TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('client', 'server', 'queue', 'cron')),
  name TEXT,
  message TEXT NOT NULL,
  stack TEXT,
  route TEXT,
  browser TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'filed', 'ignored')),
  github_issue INTEGER,
  -- count when last filed or updated on GitHub, so we only update on real growth.
  filed_count INTEGER NOT NULL DEFAULT 0,
  -- When the GitHub issue was last checked against new occurrences.
  synced_at TEXT
);
CREATE INDEX error_groups_last_seen_idx ON error_groups (last_seen DESC);

-- Offices whose form keeps failing, by bioguide id. One GitHub issue each.
CREATE TABLE form_health (
  bioguide_id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('failing', 'ok')),
  failures INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  sample_errors TEXT,
  github_issue INTEGER,
  updated_at TEXT NOT NULL
);
