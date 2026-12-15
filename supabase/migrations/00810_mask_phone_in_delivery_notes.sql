-- The MSG91 delivery webhook used to write the recipient's full phone number into
--   audit_trail.changes -> sms_delivery -> new   "Delivered (SMS to 919876543210)"
--   activities.description                       "SMS to 919876543210: Delivered. Template: ..."
-- and the proposal routes wrote it into activities.description too, as
--   "... sent via WhatsApp to 9876543210. Payment link: ..."
-- New delivery notes are masked in code (maskPhone in src/lib/utils.ts, "XXXXXXXX3210").
-- This masks the ones already written, to the same form: every digit but the last
-- four becomes X.
--
-- Only the text right after "SMS to " / "WhatsApp to " is touched. A value that is
-- already masked has fewer than six digits in a row, so it is skipped and the
-- migration is safe to re-run. whatsapp_messages.to_number is not changed: the
-- messaging module needs it to send and to match replies.
--
-- Rollback: none possible by design; the numbers are not kept in these notes
-- anywhere else, only in whatsapp_messages.to_number.

CREATE FUNCTION pg_temp.mask_phone_in_note(note text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  found  text;
  digits text;
BEGIN
  found := substring(note FROM '(?:SMS|WhatsApp) to (\+?[0-9][0-9 -]{4,}[0-9])');
  IF found IS NULL THEN
    RETURN note;
  END IF;
  digits := regexp_replace(found, '\D', '', 'g');
  IF length(digits) < 5 THEN
    RETURN note;
  END IF;
  RETURN replace(note, found, repeat('X', length(digits) - 4) || right(digits, 4));
END;
$$;

UPDATE audit_trail
SET changes = jsonb_set(
  changes,
  '{sms_delivery,new}',
  to_jsonb(pg_temp.mask_phone_in_note(changes #>> '{sms_delivery,new}'))
)
WHERE changes #>> '{sms_delivery,new}' ~ '(SMS|WhatsApp) to \+?[0-9][0-9 -]{4,}[0-9]';

UPDATE activities
SET description = pg_temp.mask_phone_in_note(description)
WHERE type = 'note'
  AND description ~ '(SMS|WhatsApp) to \+?[0-9][0-9 -]{4,}[0-9]';
