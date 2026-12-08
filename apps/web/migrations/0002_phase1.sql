-- Phase 1 tables: accounts, profiles, campaigns with versioned letters, topics,
-- AI moderation, rate limits and emailed send confirmations.
-- Timestamps are ISO 8601 UTC text, as in 0001_baseline.sql.

-- Sign-in (email link) and sessions. Only a hash of each token is stored.
CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_sign_in_at TEXT
);

CREATE TABLE sign_in_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  redirect_to TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX sign_in_tokens_email_idx ON sign_in_tokens (email);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- Visibility is chosen at sign-up with no default (NULL until chosen).
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  handle TEXT UNIQUE COLLATE NOCASE CHECK (handle IS NULL OR (length(handle) BETWEEN 3 AND 30 AND handle NOT GLOB '*[^a-z0-9-]*')),
  display_name TEXT CHECK (display_name IS NULL OR length(display_name) <= 60),
  bio TEXT CHECK (bio IS NULL OR length(bio) <= 500),
  visibility TEXT CHECK (visibility IS NULL OR visibility IN ('private', 'selective', 'public')),
  show_topics INTEGER NOT NULL DEFAULT 0,
  show_campaigns INTEGER NOT NULL DEFAULT 0,
  show_letters INTEGER NOT NULL DEFAULT 0,
  moderation_status TEXT NOT NULL DEFAULT 'pending' CHECK (moderation_status IN ('pending', 'approved', 'limited', 'blocked')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Private: never shown publicly, only to the signed-in owner.
CREATE TABLE saved_details (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name_prefix TEXT,
  first_name TEXT,
  last_name TEXT,
  phone TEXT,
  address_line TEXT,
  zip TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE about_facts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX about_facts_user_id_idx ON about_facts (user_id);

-- Topics: Congress's policy areas plus specific issues suggested by AI.
CREATE TABLE issues (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('policy_area', 'issue')),
  policy_area_id TEXT REFERENCES issues (id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('suggested', 'active', 'merged', 'rejected')),
  merged_into TEXT REFERENCES issues (id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

ALTER TABLE message_submissions ADD COLUMN user_id TEXT;
ALTER TABLE message_submissions ADD COLUMN campaign_id TEXT;
ALTER TABLE message_submissions ADD COLUMN letter_version_id TEXT;
ALTER TABLE message_submissions ADD COLUMN issue_id TEXT;
ALTER TABLE message_submissions ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0;
-- First name and state, shown with a public letter. Nothing else about the sender is public.
ALTER TABLE message_submissions ADD COLUMN public_signature TEXT;
ALTER TABLE message_submissions ADD COLUMN moderation_status TEXT;
CREATE INDEX message_submissions_user_id_idx ON message_submissions (user_id, submitted_at DESC);
CREATE INDEX message_submissions_campaign_id_idx ON message_submissions (campaign_id, submitted_at DESC);
CREATE INDEX message_submissions_issue_id_idx ON message_submissions (issue_id, submitted_at DESC);

-- Campaigns: new phase 1 fields. body_markdown holds the page text.
ALTER TABLE campaigns ADD COLUMN issue_id TEXT REFERENCES issues (id);
ALTER TABLE campaigns ADD COLUMN recipients TEXT NOT NULL DEFAULT 'all' CHECK (recipients IN ('all', 'senate', 'house'));
ALTER TABLE campaigns ADD COLUMN goal INTEGER CHECK (goal IS NULL OR goal BETWEEN 1 AND 10000000);
ALTER TABLE campaigns ADD COLUMN allow_stories INTEGER NOT NULL DEFAULT 1;
ALTER TABLE campaigns ADD COLUMN show_public_letters INTEGER NOT NULL DEFAULT 1;
ALTER TABLE campaigns ADD COLUMN ask_for_updates INTEGER NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN moderation_status TEXT NOT NULL DEFAULT 'pending' CHECK (moderation_status IN ('pending', 'approved', 'limited', 'blocked'));
ALTER TABLE campaigns ADD COLUMN moderation_reason TEXT;
ALTER TABLE campaigns ADD COLUMN current_version_id TEXT;

-- Each major letter version is its own campaign as far as congressional offices see it.
CREATE TABLE campaign_letter_versions (
  id TEXT PRIMARY KEY NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  letter_text TEXT NOT NULL CHECK (length(letter_text) BETWEEN 1 AND 10000),
  cwc_campaign_uuid TEXT NOT NULL UNIQUE,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('initial', 'minor', 'major')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (campaign_id, version_number)
);

CREATE TABLE campaign_followers (
  campaign_id TEXT NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (campaign_id, email)
);

-- AI moderation decisions, kept for appeals and the weekly digest.
CREATE TABLE moderation_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('campaign', 'letter', 'profile', 'issue')),
  item_id TEXT NOT NULL,
  model TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'limit', 'block')),
  categories TEXT CHECK (categories IS NULL OR json_valid(categories)),
  reason TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('publish', 'edit', 'report', 'appeal')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX moderation_reviews_item_idx ON moderation_reviews (item_type, item_id, created_at DESC);
CREATE INDEX moderation_reviews_created_at_idx ON moderation_reviews (created_at DESC);

CREATE TABLE reports (
  id TEXT PRIMARY KEY NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('campaign', 'letter', 'profile')),
  item_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  request_ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX reports_item_idx ON reports (item_type, item_id);

-- Fixed-window counters for rate limits (per IP hash, per email hash, ...).
CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

-- Sends prepared by an assistant (MCP) wait here until a human clicks the emailed link.
-- The payload holds personal details, so it is deleted on confirmation or expiry.
CREATE TABLE pending_sends (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  email_hash TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  source TEXT NOT NULL CHECK (source IN ('mcp')),
  expires_at TEXT NOT NULL,
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX pending_sends_expires_at_idx ON pending_sends (expires_at);

-- Congress.gov's 32 legislative policy areas.
INSERT INTO issues (id, slug, name, kind) VALUES
  ('pa-agriculture-and-food', 'agriculture-and-food', 'Agriculture and Food', 'policy_area'),
  ('pa-animals', 'animals', 'Animals', 'policy_area'),
  ('pa-armed-forces-and-national-security', 'armed-forces-and-national-security', 'Armed Forces and National Security', 'policy_area'),
  ('pa-arts-culture-religion', 'arts-culture-religion', 'Arts, Culture, Religion', 'policy_area'),
  ('pa-civil-rights-and-liberties', 'civil-rights-and-liberties', 'Civil Rights and Liberties, Minority Issues', 'policy_area'),
  ('pa-commerce', 'commerce', 'Commerce', 'policy_area'),
  ('pa-congress', 'congress', 'Congress', 'policy_area'),
  ('pa-crime-and-law-enforcement', 'crime-and-law-enforcement', 'Crime and Law Enforcement', 'policy_area'),
  ('pa-economics-and-public-finance', 'economics-and-public-finance', 'Economics and Public Finance', 'policy_area'),
  ('pa-education', 'education', 'Education', 'policy_area'),
  ('pa-emergency-management', 'emergency-management', 'Emergency Management', 'policy_area'),
  ('pa-energy', 'energy', 'Energy', 'policy_area'),
  ('pa-environmental-protection', 'environmental-protection', 'Environmental Protection', 'policy_area'),
  ('pa-families', 'families', 'Families', 'policy_area'),
  ('pa-finance-and-financial-sector', 'finance-and-financial-sector', 'Finance and Financial Sector', 'policy_area'),
  ('pa-foreign-trade-and-international-finance', 'foreign-trade-and-international-finance', 'Foreign Trade and International Finance', 'policy_area'),
  ('pa-government-operations-and-politics', 'government-operations-and-politics', 'Government Operations and Politics', 'policy_area'),
  ('pa-health', 'health', 'Health', 'policy_area'),
  ('pa-housing-and-community-development', 'housing-and-community-development', 'Housing and Community Development', 'policy_area'),
  ('pa-immigration', 'immigration', 'Immigration', 'policy_area'),
  ('pa-international-affairs', 'international-affairs', 'International Affairs', 'policy_area'),
  ('pa-labor-and-employment', 'labor-and-employment', 'Labor and Employment', 'policy_area'),
  ('pa-law', 'law', 'Law', 'policy_area'),
  ('pa-native-americans', 'native-americans', 'Native Americans', 'policy_area'),
  ('pa-public-lands-and-natural-resources', 'public-lands-and-natural-resources', 'Public Lands and Natural Resources', 'policy_area'),
  ('pa-science-technology-communications', 'science-technology-communications', 'Science, Technology, Communications', 'policy_area'),
  ('pa-social-sciences-and-history', 'social-sciences-and-history', 'Social Sciences and History', 'policy_area'),
  ('pa-social-welfare', 'social-welfare', 'Social Welfare', 'policy_area'),
  ('pa-sports-and-recreation', 'sports-and-recreation', 'Sports and Recreation', 'policy_area'),
  ('pa-taxation', 'taxation', 'Taxation', 'policy_area'),
  ('pa-transportation-and-public-works', 'transportation-and-public-works', 'Transportation and Public Works', 'policy_area'),
  ('pa-water-resources-development', 'water-resources-development', 'Water Resources Development', 'policy_area');
