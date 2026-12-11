-- Machine-readable detail for staff enrollment events (for example which device a
-- card read window is open on, and when it ends). `detail` stays plain text for people.
ALTER TABLE staff_enrollment_events ADD COLUMN IF NOT EXISTS data jsonb;

-- Rollback:
--   ALTER TABLE staff_enrollment_events DROP COLUMN data;
