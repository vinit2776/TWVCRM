-- ============================================================
-- 00801: Staff claim on an approved task spend
--
-- A staff member who paid an approved no-PO spend from their own money claims
-- it back: the payment fields added in 00796 are filled in, and this column
-- holds the amount claimed (never above the approved amount). Null on every
-- other request.
--
-- Rollback:
--   ALTER TABLE purchase_requests DROP COLUMN spend_claim_amount;
-- ============================================================

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS spend_claim_amount NUMERIC(12,2) CHECK (spend_claim_amount IS NULL OR spend_claim_amount > 0);
