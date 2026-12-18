-- Proforma cancellation needs a second admin.
--
-- A request to cancel a CRM proforma is parked on the statement until a
-- different admin approves it. GST invoices are untouched: they already end
-- with Accounts uploading a Tally credit note.
--
-- ROLLBACK:
--   ALTER TABLE billing_statements
--     DROP COLUMN IF EXISTS pi_cancel_requested_at,
--     DROP COLUMN IF EXISTS pi_cancel_requested_by,
--     DROP COLUMN IF EXISTS pi_cancel_reason;

ALTER TABLE billing_statements
  ADD COLUMN IF NOT EXISTS pi_cancel_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pi_cancel_requested_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS pi_cancel_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_billing_statements_pi_cancel_pending
  ON billing_statements (pi_cancel_requested_at)
  WHERE pi_cancel_requested_at IS NOT NULL AND voided_at IS NULL;
