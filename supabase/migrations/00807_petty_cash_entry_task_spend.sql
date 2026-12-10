-- ============================================================
-- 00807: Petty cash expense paid for an approved task spend
--
-- When the approver chose "no PO", the money can be paid from petty cash. The
-- expense names the spend it pays; the expense keeps its own normal petty cash
-- approval. Nullable; ordinary expenses never set it.
--
-- Rollback:
--   DROP INDEX IF EXISTS idx_pc_entries_task_spend_pr;
--   ALTER TABLE petty_cash_entries DROP COLUMN task_spend_pr_id;
-- ============================================================

ALTER TABLE petty_cash_entries
  ADD COLUMN IF NOT EXISTS task_spend_pr_id UUID REFERENCES purchase_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pc_entries_task_spend_pr
  ON petty_cash_entries(task_spend_pr_id)
  WHERE task_spend_pr_id IS NOT NULL;
