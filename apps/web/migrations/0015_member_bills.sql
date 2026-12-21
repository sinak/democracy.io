-- What each member of Congress has sponsored lately, from the Congress.gov API, for
-- the public legislator pages. One row per member, replaced about once a day by the
-- hourly cron (app/lib/bills.server.ts). All public data: safe to delete and refill.
CREATE TABLE member_bills (
  bioguide_id TEXT PRIMARY KEY NOT NULL,
  -- MemberBills as JSON (app/lib/bills.ts). NULL until the first successful fetch.
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  -- When this row is next due for a refresh.
  next_fetch_at TEXT NOT NULL
);
CREATE INDEX member_bills_next_fetch_idx ON member_bills (next_fetch_at);
