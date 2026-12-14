-- Campaign end time, set by the organizer (e.g. before a committee vote). After it,
-- the campaign stops taking letters. ends_at is UTC ISO 8601; ends_tz is the IANA time
-- zone the organizer picked it in, so the page shows it the way they meant it.
ALTER TABLE campaigns ADD COLUMN ends_at TEXT;
ALTER TABLE campaigns ADD COLUMN ends_tz TEXT;
