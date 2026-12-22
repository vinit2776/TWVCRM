-- ============================================================
-- 00796: Task spend that was already paid (approved verbally)
--
-- A record of money that has already moved. It creates no vendor bill, petty
-- cash entry or payment. The request's created_at is set to the date paid, so
-- the existing budget queries count it in that month; spend_recorded_at keeps
-- the real entry time.
--
-- Rollback:
--   ALTER TABLE purchase_requests
--     DROP COLUMN spend_paid_on, DROP COLUMN spend_paid_mode,
--     DROP COLUMN spend_paid_reference, DROP COLUMN spend_paid_by,
--     DROP COLUMN spend_paid_staff_id, DROP COLUMN spend_verbal_approver_id,
--     DROP COLUMN spend_existing_ref, DROP COLUMN spend_recorded_at,
--     DROP COLUMN spend_bill_path, DROP COLUMN spend_bill_name,
--     DROP COLUMN spend_repaid_on, DROP COLUMN spend_repaid_mode,
--     DROP COLUMN spend_repaid_reference, DROP COLUMN spend_repaid_by;
-- ============================================================

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS spend_paid_on            DATE,
  ADD COLUMN IF NOT EXISTS spend_paid_mode          TEXT
    CHECK (spend_paid_mode IN ('cash', 'upi', 'bank_transfer', 'cheque', 'card')),
  ADD COLUMN IF NOT EXISTS spend_paid_reference     TEXT,
  -- Whose money: the company's account, someone's petty cash, or a staff member's own.
  ADD COLUMN IF NOT EXISTS spend_paid_by            TEXT
    CHECK (spend_paid_by IN ('company', 'petty_cash', 'staff')),
  ADD COLUMN IF NOT EXISTS spend_paid_staff_id      UUID REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS spend_verbal_approver_id UUID REFERENCES public.users(id),
  -- Vendor bill or petty cash number, if it is already entered there.
  ADD COLUMN IF NOT EXISTS spend_existing_ref       TEXT,
  ADD COLUMN IF NOT EXISTS spend_recorded_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS spend_bill_path          TEXT,
  ADD COLUMN IF NOT EXISTS spend_bill_name          TEXT,
  ADD COLUMN IF NOT EXISTS spend_repaid_on          DATE,
  ADD COLUMN IF NOT EXISTS spend_repaid_mode        TEXT
    CHECK (spend_repaid_mode IN ('cash', 'upi', 'bank_transfer', 'cheque')),
  ADD COLUMN IF NOT EXISTS spend_repaid_reference   TEXT,
  ADD COLUMN IF NOT EXISTS spend_repaid_by          UUID REFERENCES public.users(id);
