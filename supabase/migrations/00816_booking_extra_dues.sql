-- Extras an aggregator booking's attendee has not paid: why they were let go
-- unpaid, and any waive off. One row per booking, written only by the server.
CREATE TABLE IF NOT EXISTS booking_extra_dues (
  booking_id             uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  unpaid_reason          text,
  unpaid_at              timestamptz,
  unpaid_by              uuid REFERENCES users(id),
  waive_requested_reason text,
  waive_requested_at     timestamptz,
  waive_requested_by     uuid REFERENCES users(id),
  waived_amount          numeric(12,2) NOT NULL DEFAULT 0 CHECK (waived_amount >= 0),
  waived_reason          text,
  waived_at              timestamptz,
  waived_by              uuid REFERENCES users(id)
);

ALTER TABLE booking_extra_dues ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_extra_dues_select ON booking_extra_dues;
CREATE POLICY booking_extra_dues_select ON booking_extra_dues
  FOR SELECT TO authenticated USING (true);
