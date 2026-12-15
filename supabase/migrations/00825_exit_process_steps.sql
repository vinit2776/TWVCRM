-- 00825: the exit as a fixed process ending in the deposit refund.
--
--   1. Exit starts (sales, or automatically when a contract ends)
--   2. Sales clearance            ┐ side by side
--   3. Floor inspection & claims  ┘
--   4. A manager verifies the claim amounts (not whoever listed them)
--   5. Accounts records the customer was told, raises a GST invoice for the
--      approved claims, and uses the deposit against what's owed
--   6. Refund: sales sends, an admin approves, accounts pays (exit_settlements)
--
-- Each step's sign-off is stored on the exit. Writes go through the API with
-- the service role, as for the rest of contract_exits (00614).
--
-- Rollback:
--   ALTER TABLE contract_exits
--     DROP COLUMN sales_cleared_at, DROP COLUMN sales_cleared_by, DROP COLUMN sales_clearance_note,
--     DROP COLUMN claims_submitted_at, DROP COLUMN claims_submitted_by,
--     DROP COLUMN claims_returned_at, DROP COLUMN claims_returned_by, DROP COLUMN claims_return_reason,
--     DROP COLUMN claims_approved_at, DROP COLUMN claims_approved_by,
--     DROP COLUMN customer_informed_on, DROP COLUMN customer_informed_how,
--     DROP COLUMN customer_response, DROP COLUMN customer_informed_by,
--     DROP COLUMN damage_invoice_id;
--   ALTER TABLE contract_exit_charges DROP COLUMN approved_amount, DROP COLUMN approval_note;
--   (and restore the old charge_type check, after removing rows of the new types)

ALTER TABLE contract_exits
  ADD COLUMN IF NOT EXISTS sales_cleared_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sales_cleared_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sales_clearance_note  TEXT,
  ADD COLUMN IF NOT EXISTS claims_submitted_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claims_submitted_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS claims_returned_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claims_returned_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS claims_return_reason  TEXT,
  ADD COLUMN IF NOT EXISTS claims_approved_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claims_approved_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS customer_informed_on  DATE,
  ADD COLUMN IF NOT EXISTS customer_informed_how TEXT,
  ADD COLUMN IF NOT EXISTS customer_response     TEXT,
  ADD COLUMN IF NOT EXISTS customer_informed_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS damage_invoice_id     UUID REFERENCES proforma_invoices(id) ON DELETE SET NULL;

-- The amount the manager approved for each claim (0 = waived), and why it changed.
ALTER TABLE contract_exit_charges
  ADD COLUMN IF NOT EXISTS approved_amount NUMERIC(12,2) CHECK (approved_amount IS NULL OR approved_amount >= 0),
  ADD COLUMN IF NOT EXISTS approval_note   TEXT;

-- Carpet and furniture repairs are the common claims besides breakage and painting.
ALTER TABLE contract_exit_charges DROP CONSTRAINT IF EXISTS contract_exit_charges_charge_type_check;
ALTER TABLE contract_exit_charges ADD CONSTRAINT contract_exit_charges_charge_type_check
  CHECK (charge_type IN ('breakage', 'painting', 'carpet_repair', 'furniture_repair', 'missing_item', 'extra_use', 'other'));

NOTIFY pgrst, 'reload schema';
