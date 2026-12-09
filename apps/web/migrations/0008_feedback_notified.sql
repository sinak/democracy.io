-- When someone who left an email with a bug report or idea was told it's fixed
-- (or, if its issue was closed without a fix, when we stopped checking). The
-- address itself is deleted once the email is sent.
ALTER TABLE feedback ADD COLUMN notified_at TEXT;
