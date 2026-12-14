-- VO combined payment reminders: backlog sign-off columns and the two settings.
-- An invoice created before the go-live date is "backlog". Nothing about a party
-- with unsigned backlog is emailed until an admin signs each invoice off, which
-- stamps reminder_enrolled_at. No new table, so no new RLS: billing_statements
-- policies already cover the columns and writes go through the API.
--
-- Missing or unknown settings mean "off", so applying this changes nothing.

ALTER TABLE billing_statements
  ADD COLUMN IF NOT EXISTS reminder_enrolled_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_enrolled_by uuid REFERENCES users(id);

INSERT INTO app_settings (key, value)
VALUES ('vo_reminders_mode', 'off')
ON CONFLICT (key) DO NOTHING;

-- Rollback:
--   ALTER TABLE billing_statements DROP COLUMN IF EXISTS reminder_enrolled_at, DROP COLUMN IF EXISTS reminder_enrolled_by;
--   DELETE FROM app_settings WHERE key IN ('vo_reminders_mode', 'vo_reminders_go_live_at');
