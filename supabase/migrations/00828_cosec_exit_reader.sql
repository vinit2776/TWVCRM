-- A door can have a separate exit reader that is a slave of its main controller (same IP and
-- port). Fingerprints may need enrolling at that exit unit too, and the controller cannot report
-- whether they were, so staff record it. has_exit_reader marks such doors; exit_fingerprint_at
-- says when a person's exit-unit fingerprint was confirmed.
--
-- Rollback:
--   ALTER TABLE cosec_access_users DROP COLUMN exit_fingerprint_at;
--   ALTER TABLE cosec_devices DROP COLUMN has_exit_reader;
--   (and restore the previous kind check from 00827)

ALTER TABLE cosec_devices ADD COLUMN has_exit_reader boolean NOT NULL DEFAULT false;
ALTER TABLE cosec_access_users ADD COLUMN exit_fingerprint_at timestamptz;

ALTER TABLE cosec_enrollment_events DROP CONSTRAINT cosec_enrollment_events_kind_check;
ALTER TABLE cosec_enrollment_events ADD CONSTRAINT cosec_enrollment_events_kind_check
  CHECK (kind IN (
    'sent_to_door', 'fingerprint_started', 'fingerprint_enrolled',
    'card_issued', 're_sent', 'exit_fingerprint_enrolled'));

-- Perungudi Main Entrance has a slave exit reader (reader3 on the controller).
UPDATE cosec_devices SET has_exit_reader = true WHERE device_code = 'TWV-D-006';
