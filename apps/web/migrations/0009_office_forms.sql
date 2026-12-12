-- The last good form Phantom gave for each office (PR 230). Used only when a
-- live lookup fails, so a send can still pick the topic an office requires.
-- form: the LegislatorForm JSON. updated_at: when it was last confirmed.
-- A lookup that says the office has no form (defunct, unsupported) deletes its row.
CREATE TABLE office_forms (
  bioguide_id TEXT PRIMARY KEY,
  form TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
