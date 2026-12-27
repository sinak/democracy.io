CREATE TABLE report_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE asks (
  id TEXT PRIMARY KEY NOT NULL,
  policy_area_id TEXT REFERENCES issues(id),
  label TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(policy_area_id, label)
);

CREATE UNIQUE INDEX unclassified_asks ON asks(label) WHERE policy_area_id IS NULL;

CREATE TABLE letter_asks (
  batch_id TEXT PRIMARY KEY NOT NULL,
  ask_id TEXT REFERENCES asks(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('ask','none','unusable')),
  -- Reuse even a "none" answer, without storing another copy of the letter.
  policy_area_id TEXT REFERENCES issues(id),
  text_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((outcome='ask') = (ask_id IS NOT NULL))
);
CREATE INDEX letter_asks_by_ask ON letter_asks(ask_id);
CREATE INDEX letter_asks_reuse ON letter_asks(text_hash);

CREATE TABLE monthly_reports (
  month TEXT PRIMARY KEY NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND substr(month,6) BETWEEN '01' AND '12'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  publish_at TEXT,
  preview_id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  waiting INTEGER NOT NULL DEFAULT 0,
  headline TEXT NOT NULL,
  dek TEXT NOT NULL,
  story TEXT NOT NULL CHECK (json_valid(story)),
  -- Published values only. A private campaign reference lets readers recheck moderation.
  stats TEXT NOT NULL CHECK (json_valid(stats)),
  model TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Pick one successful or queued office across all periods, before filtering
-- by month or week. The correlated lookup uses the batch_id index.
CREATE VIEW report_offices AS
SELECT id, batch_id, submitted_at, state_abbreviation, message_body, issue_id, campaign_id
FROM message_submissions
WHERE lower(delivery_status) NOT IN ('error', 'captcha_needed')
  AND subject NOT LIKE 'TEST - please ignore%';

CREATE VIEW report_submissions AS
SELECT m.batch_id, m.submitted_at, m.state_abbreviation AS state, m.message_body AS body, m.campaign_id,
       coalesce(i.policy_area_id, i.id) AS area,
       CASE WHEN i.kind = 'issue' AND i.status = 'active' THEN i.id
            WHEN i.status = 'merged' THEN i.merged_into END AS issue,
       CASE WHEN i.status = 'suggested' THEN i.id END AS suggestion
FROM report_offices m LEFT JOIN issues i ON i.id = m.issue_id
WHERE m.id = (SELECT o.id FROM report_offices o WHERE o.batch_id=m.batch_id
              ORDER BY julianday(o.submitted_at), o.id LIMIT 1);
