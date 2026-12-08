-- Topics: AI tags each message with a specific issue in the background; an admin
-- approves, renames, merges or rejects suggested issues.

-- 1 once the background tagger has looked at a message (whether or not it found an issue).
ALTER TABLE message_submissions ADD COLUMN issue_checked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX message_submissions_issue_checked_idx ON message_submissions (issue_checked, submitted_at);
CREATE INDEX issues_policy_area_idx ON issues (policy_area_id, status);

-- Where each message counts. A suggested or rejected issue counts toward its
-- policy area; a merged issue counts toward the issue it was merged into.
CREATE VIEW message_topics AS
SELECT
  ms.id AS submission_id,
  ms.batch_id,
  ms.submitted_at,
  ms.bioguide_id,
  ms.state_abbreviation,
  ms.campaign_id,
  CASE
    WHEN i.status = 'active' THEN i.id
    WHEN i.status = 'merged' THEN i.merged_into
    ELSE i.policy_area_id
  END AS issue_id,
  coalesce(i.policy_area_id, i.id) AS policy_area_id
FROM message_submissions ms
JOIN issues i ON i.id = ms.issue_id
WHERE lower(ms.delivery_status) <> 'error';
