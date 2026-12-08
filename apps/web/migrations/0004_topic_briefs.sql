-- Short, sourced summaries of recent news on each topic, researched daily with web
-- search. Searches use only the topic's name: nothing a person writes is sent.
CREATE TABLE topic_briefs (
  issue_id TEXT PRIMARY KEY NOT NULL REFERENCES issues (id),
  summary TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  generated_at TEXT NOT NULL
);
CREATE INDEX topic_briefs_generated_idx ON topic_briefs (generated_at);
