-- Booking aggregators: companies that send guests for room bookings and pay after
-- the event, one proforma per booking. Deliberately separate from `aggregators`,
-- which is Virtual Office only.
--
-- Two payers on one booking: the aggregator owes the room charge, the attendee
-- owes any extras. booking_payments.payer and booking_gst_tasks.payer keep them
-- apart.
--
-- Number is provisional: renumber after main's latest at merge.
-- Rollback: drop the function; drop the added columns (after voiding or deleting
-- statements with created_via = 'booking_aggregator_pi'); restore the two CHECKs
-- from 00722 and 00724; drop booking_aggregators.

CREATE TABLE booking_aggregators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  company_name TEXT NOT NULL CHECK (length(btrim(company_name)) > 0),
  billing_email TEXT NOT NULL CHECK (length(btrim(billing_email)) > 0),
  contact_mobile TEXT NOT NULL CHECK (length(btrim(contact_mobile)) > 0),
  gst_number TEXT,
  billing_address TEXT NOT NULL CHECK (length(btrim(billing_address)) > 0),
  billing_state TEXT NOT NULL CHECK (length(btrim(billing_state)) > 0),
  payment_due_days INTEGER NOT NULL DEFAULT 7 CHECK (payment_due_days BETWEEN 0 AND 90),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX booking_aggregators_name_unique ON booking_aggregators (lower(btrim(name)));

-- Signed-in staff read; writes only through the service role (admin API routes).
ALTER TABLE booking_aggregators ENABLE ROW LEVEL SECURITY;
CREATE POLICY booking_aggregators_select ON booking_aggregators
  FOR SELECT TO authenticated USING (true);

ALTER TABLE bookings
  ADD COLUMN booking_aggregator_id UUID REFERENCES booking_aggregators(id) ON DELETE RESTRICT;

CREATE INDEX idx_bookings_booking_aggregator ON bookings (booking_aggregator_id)
  WHERE booking_aggregator_id IS NOT NULL;

-- The aggregator's own booking ID cannot be used twice. A cancelled booking
-- frees it, so a rebooked event can keep the same ID.
CREATE UNIQUE INDEX bookings_aggregator_ref_unique
  ON bookings (booking_aggregator_id, lower(btrim(aggregator_booking_id)))
  WHERE booking_aggregator_id IS NOT NULL AND status <> 'cancelled';

ALTER TABLE booking_payments
  ADD COLUMN payer TEXT NOT NULL DEFAULT 'customer' CHECK (payer IN ('customer', 'aggregator')),
  ADD COLUMN tds_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tds_amount >= 0);

ALTER TABLE booking_gst_tasks
  ADD COLUMN payer TEXT NOT NULL DEFAULT 'customer' CHECK (payer IN ('customer', 'aggregator'));

ALTER TABLE billing_statements
  ADD COLUMN booking_aggregator_id UUID REFERENCES booking_aggregators(id) ON DELETE RESTRICT;

CREATE INDEX idx_billing_statements_booking_aggregator ON billing_statements (booking_aggregator_id)
  WHERE booking_aggregator_id IS NOT NULL;

-- One live proforma per aggregator booking.
CREATE UNIQUE INDEX billing_statements_aggregator_pi_unique
  ON billing_statements (booking_id)
  WHERE created_via = 'booking_aggregator_pi' AND voided_at IS NULL;

ALTER TABLE billing_statements
  DROP CONSTRAINT IF EXISTS billing_statements_created_via_check;
ALTER TABLE billing_statements
  ADD CONSTRAINT billing_statements_created_via_check
  CHECK (created_via IS NULL OR created_via IN (
    'cron',
    'ad_hoc_request',
    'manual_correction',
    'legacy',
    'proposal_pi',
    'adhoc_invoice',
    'vo_case_request',
    'vo_aggregator_monthly',
    'booking_pi',
    'booking_aggregator_pi'  -- proforma to a booking aggregator, room charge only
  ));

ALTER TABLE receivable_reminder_sends
  DROP CONSTRAINT IF EXISTS receivable_reminder_sends_kind_check;
ALTER TABLE receivable_reminder_sends
  ADD CONSTRAINT receivable_reminder_sends_kind_check
  CHECK (kind IN ('deposit', 'topup', 'adhoc_invoice', 'booking_pi', 'booking_aggregator'));

-- Records an aggregator's payment: the same locked balance check as any booking
-- payment, then stamped with payer and TDS in the same transaction. p_amount is
-- what the invoice is credited with (cash received plus TDS).
CREATE OR REPLACE FUNCTION insert_aggregator_booking_payment(
  p_booking_id UUID,
  p_amount NUMERIC,
  p_tds_amount NUMERIC,
  p_payment_mode TEXT,
  p_payment_reference TEXT,
  p_created_by UUID,
  p_verification_notes TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF p_tds_amount < 0 OR p_tds_amount >= p_amount THEN
    RETURN jsonb_build_object('error', 'TDS must be less than the amount being settled');
  END IF;

  v_result := insert_booking_payment_atomic(
    p_booking_id, p_amount, p_payment_mode, p_payment_reference, 'verified', p_created_by,
    NULL, NULL, NULL, NULL, p_verification_notes
  );
  IF v_result ? 'error' THEN
    RETURN v_result;
  END IF;

  UPDATE booking_payments
     SET payer = 'aggregator', tds_amount = p_tds_amount
   WHERE id = (v_result->'payment'->>'id')::uuid;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION insert_aggregator_booking_payment(UUID, NUMERIC, NUMERIC, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION insert_aggregator_booking_payment(UUID, NUMERIC, NUMERIC, TEXT, TEXT, UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
