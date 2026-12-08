-- Admin alerts sent by the hourly job (OpenRouter spend, failing deliveries), so each
-- alert goes out once per period instead of every hour.
CREATE TABLE alert_log (
  key TEXT PRIMARY KEY NOT NULL,
  sent_at TEXT NOT NULL
);
