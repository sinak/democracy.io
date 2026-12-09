-- "We'll email you when it's fixed" (emailFixedReports in triage.server.ts).
-- notify_when_fixed: they left an email with a problem or idea on a form that
-- promised this. Older rows stay 0: those addresses were given for a reply.
-- notified_at: set when the email is claimed for sending, so it goes once. The
-- address itself is deleted once the email is sent.
ALTER TABLE feedback ADD COLUMN notify_when_fixed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feedback ADD COLUMN notified_at TEXT;
