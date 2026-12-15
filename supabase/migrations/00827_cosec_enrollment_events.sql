-- A readable record of what was enrolled for a person on a door, when, and by whom.
-- One row per event on a cosec_access_users row (a person on one door): sent to the door,
-- fingerprint started, fingerprint enrolled, card issued, re-sent after the door lost them.
-- Written by server routes only (service role). Signed-in users can read.
--
-- Rollback: DROP TABLE cosec_enrollment_events;

CREATE TABLE cosec_enrollment_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  access_user_id  uuid NOT NULL REFERENCES cosec_access_users(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN (
                    'sent_to_door', 'fingerprint_started', 'fingerprint_enrolled',
                    'card_issued', 're_sent')),
  detail          text,
  performed_by    uuid REFERENCES users(id) ON DELETE SET NULL,  -- NULL = the door or the system
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_cosec_enrollment_events_access_user
  ON cosec_enrollment_events (access_user_id, created_at DESC);

ALTER TABLE cosec_enrollment_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "authenticated read cosec_enrollment_events"
  ON cosec_enrollment_events FOR SELECT TO authenticated USING (true);
