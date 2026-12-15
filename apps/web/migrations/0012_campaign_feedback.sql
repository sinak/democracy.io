ALTER TABLE campaigns ADD COLUMN next_step_url TEXT;
ALTER TABLE campaigns ADD COLUMN next_step_label TEXT;

-- Same value for every office in a batch. Older and non-campaign sends stay NULL.
ALTER TABLE message_submissions ADD COLUMN personalization TEXT
  CHECK (personalization IN ('written', 'added', 'changed'));
