-- ============================================================
-- 00776: Spend on tasks / work orders (stage 1)
--
-- A spend raised from a ticket is a material request that remembers its
-- ticket. No new table: purchase_requests already carries the approval,
-- budget checks and PO chain, and already has RLS.
--
-- Plan: docs/plans/task-spend.md
--
-- Rollback:
--   DROP INDEX IF EXISTS idx_purchase_requests_facility_issue;
--   ALTER TABLE purchase_requests
--     DROP COLUMN facility_issue_id, DROP COLUMN spend_vendor_id,
--     DROP COLUMN spend_vendor_name, DROP COLUMN spend_po_suggested,
--     DROP COLUMN spend_po_required, DROP COLUMN spend_after_work;
-- ============================================================

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS facility_issue_id  UUID REFERENCES facility_issues(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS spend_vendor_id    UUID REFERENCES procurement_vendors(id),
  ADD COLUMN IF NOT EXISTS spend_vendor_name  TEXT,
  ADD COLUMN IF NOT EXISTS spend_po_suggested BOOLEAN NOT NULL DEFAULT false,
  -- NULL until approved; then the approver's decision.
  ADD COLUMN IF NOT EXISTS spend_po_required  BOOLEAN,
  ADD COLUMN IF NOT EXISTS spend_after_work   BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_purchase_requests_facility_issue
  ON purchase_requests(facility_issue_id)
  WHERE facility_issue_id IS NOT NULL;
