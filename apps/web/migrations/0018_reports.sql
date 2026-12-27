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
CREATE INDEX letter_asks_reuse ON letter_asks(policy_area_id, text_hash);

CREATE TABLE monthly_reports (
  month TEXT PRIMARY KEY NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND substr(month,6) BETWEEN '01' AND '12'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  publish_at TEXT,
  headline TEXT NOT NULL,
  dek TEXT NOT NULL,
  story TEXT NOT NULL CHECK (json_valid(story)),
  stats TEXT NOT NULL CHECK (json_valid(stats)),
  model TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Same topic resolution as message_topics, but keep unclassified sends in
-- the total and filter delivery status like send_counts. Group by batch
-- AFTER filtering so a failed delivery can't hide a successful one.
CREATE VIEW report_submissions AS
SELECT m.batch_id, m.submitted_at, m.state_abbreviation AS state, m.message_body AS body,
       coalesce(i.policy_area_id, i.id) AS area,
       CASE WHEN i.kind = 'issue' AND i.status = 'active' THEN i.id
            WHEN i.status = 'merged' THEN i.merged_into END AS issue,
       CASE WHEN i.status = 'suggested' THEN i.id END AS suggestion
FROM message_submissions m LEFT JOIN issues i ON i.id = m.issue_id
WHERE lower(m.delivery_status) NOT IN ('error', 'captcha_needed')
  AND m.subject NOT LIKE 'TEST - please ignore%';
