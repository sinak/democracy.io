-- Earlier successes and batch confirmations have no known delivery time.
ALTER TABLE message_submissions ADD COLUMN delivered_at TEXT;
