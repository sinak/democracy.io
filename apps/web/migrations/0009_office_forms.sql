-- The last form Phantom gave for each office (PR 230). Used only when a
-- live lookup fails, so a send can still pick the topic an office requires.
-- form: the LegislatorForm JSON. updated_at: when it was last confirmed.
-- An office Phantom has no form for is kept too (supported: false), so an outage
-- can't bring it back as sendable.
CREATE TABLE office_forms (
  bioguide_id TEXT PRIMARY KEY,
  form TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
