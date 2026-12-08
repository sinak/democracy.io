-- Baseline for Cloudflare D1 (SQLite), carrying over the tables that exist in the
-- current Supabase Postgres database as of 2026-12-04, so existing data can be
-- imported at cutover. Column names and nullability match production exactly.
--
-- Type mapping from Postgres:
--   uuid                 -> TEXT (generated in the app with crypto.randomUUID())
--   timestamptz          -> TEXT, ISO 8601 UTC ("2026-12-04T23:59:59.123Z")
--   enum types           -> TEXT with a CHECK constraint
--   jsonb                -> TEXT holding JSON, checked with json_valid()
--   regex CHECK on slug  -> GLOB checks (SQLite has no built-in regex)
-- Row-level security has no equivalent and isn't needed: only the Worker can reach D1.

CREATE TABLE message_submissions (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  endpoint TEXT NOT NULL,
  request_ip_hash TEXT,
  bioguide_id TEXT NOT NULL,
  recipient_name TEXT,
  topic TEXT,
  subject TEXT NOT NULL,
  message_body TEXT NOT NULL,
  subject_length INTEGER NOT NULL,
  message_length INTEGER NOT NULL,
  state_abbreviation TEXT,
  district TEXT,
  county TEXT,
  campaign_tag TEXT,
  campaign_uuid TEXT,
  campaign_org_name TEXT,
  campaign_org_url TEXT,
  delivery_status TEXT NOT NULL,
  delivery_url TEXT,
  delivery_uid TEXT,
  delivery_error TEXT
);

CREATE INDEX message_submissions_submitted_at_idx ON message_submissions (submitted_at DESC);
CREATE INDEX message_submissions_batch_id_idx ON message_submissions (batch_id);
CREATE INDEX message_submissions_bioguide_id_idx ON message_submissions (bioguide_id);
CREATE INDEX message_submissions_delivery_status_idx ON message_submissions (delivery_status);
CREATE INDEX message_submissions_state_district_idx ON message_submissions (state_abbreviation, district);
-- New: campaign totals look up sends by campaign (the review found this missing).
CREATE INDEX message_submissions_campaign_uuid_idx ON message_submissions (campaign_uuid);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY NOT NULL,
  organizer_user_id TEXT NOT NULL,
  organizer_email TEXT NOT NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  summary TEXT,
  body_markdown TEXT,
  organization_name TEXT,
  organization_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'archived', 'disabled')),
  status_before_disabled TEXT NOT NULL DEFAULT 'draft'
    CHECK (status_before_disabled IN ('draft', 'published', 'archived')),
  published_at TEXT,
  first_published_at TEXT,
  archived_at TEXT,
  disabled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (published_at IS NULL OR first_published_at IS NOT NULL),
  -- Same rule as production's regex ^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$
  CHECK (
    slug <> ''
    AND slug NOT GLOB '*[^A-Za-z0-9-]*'
    AND slug NOT GLOB '-*'
    AND slug NOT GLOB '*-'
    AND slug NOT GLOB '*--*'
  )
);

CREATE INDEX campaigns_organizer_user_id_idx ON campaigns (organizer_user_id, created_at DESC);
CREATE INDEX campaigns_status_idx ON campaigns (status, created_at DESC);

CREATE TABLE campaign_events (
  id TEXT PRIMARY KEY NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('page_view', 'flow_start')),
  metadata TEXT CHECK (metadata IS NULL OR json_valid(metadata)),
  request_ip_hash TEXT,
  user_agent TEXT,
  referrer TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX campaign_events_campaign_id_created_at_idx ON campaign_events (campaign_id, created_at DESC);
CREATE INDEX campaign_events_campaign_id_type_idx ON campaign_events (campaign_id, event_type);
