-- ============================================================
-- 00799: Vendor bill raised against an approved task spend with no PO
--
-- A bill normally reaches a task spend through its purchase order. When the
-- approver chose "no PO" there is no order, so the bill names the request
-- directly. Nullable; ordinary bills never set it.
--
-- Rollback:
--   DROP INDEX IF EXISTS idx_vendor_bills_task_spend_pr;
--   ALTER TABLE vendor_bills DROP COLUMN task_spend_pr_id;
-- ============================================================

ALTER TABLE vendor_bills
  ADD COLUMN IF NOT EXISTS task_spend_pr_id UUID REFERENCES purchase_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_vendor_bills_task_spend_pr
  ON vendor_bills(task_spend_pr_id)
  WHERE task_spend_pr_id IS NOT NULL;
