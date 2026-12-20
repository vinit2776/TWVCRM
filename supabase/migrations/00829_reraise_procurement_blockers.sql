-- Approvals must be raisable again after a reject or an expiry, and the
-- requester must see why. Procurement part: PO advances and landlord
-- electricity bills.
--
-- Rollback:
--   ALTER TABLE purchase_orders DROP COLUMN advance_rejection_reason, DROP COLUMN advance_rejected_at, DROP COLUMN advance_rejected_by;
--   (electricity part: see below)

-- 1. PO advance: keep why it was rejected, and when. No foreign key on
-- advance_rejected_by on purpose: a second users() link on purchase_orders
-- would make existing un-hinted users() embeds ambiguous for PostgREST.
ALTER TABLE purchase_orders
  ADD COLUMN IF NOT EXISTS advance_rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS advance_rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS advance_rejected_by UUID;

-- 2. Landlord electricity bill: an admin can reject a draft with a reason.
-- The bill stays a draft (so none of the one-bill-per-month/bill-number rules
-- change) and is marked rejected until its creator sends it for approval
-- again. Same reason for no FK on rejected_by as above.
--
-- Rollback:
--   ALTER TABLE electricity_bills DROP COLUMN rejection_reason, DROP COLUMN rejected_at, DROP COLUMN rejected_by;
ALTER TABLE electricity_bills
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejected_by UUID;
