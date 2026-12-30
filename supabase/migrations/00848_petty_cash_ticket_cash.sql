-- Migration 00848: ticket spends on cash slips (petty cash clean-up, stage 1).
-- A slip line can name the ticket spend it paid. A ticket repayment made in cash comes out of the
-- cash box, as other cash payments do.
-- Rollback: DROP TRIGGER pc_box_ticket_repay ON purchase_requests; DROP FUNCTION pc_box_on_ticket_repay;
--   ALTER TABLE petty_cash_slip_lines DROP COLUMN task_spend_pr_id.

ALTER TABLE petty_cash_slip_lines ADD COLUMN IF NOT EXISTS task_spend_pr_id UUID
  REFERENCES purchase_requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_pc_slip_lines_task_spend ON petty_cash_slip_lines(task_spend_pr_id)
  WHERE task_spend_pr_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pc_box_on_ticket_repay() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_amount NUMERIC(12,2);
BEGIN
  IF NEW.spend_repaid_on IS NOT NULL AND OLD.spend_repaid_on IS NULL AND NEW.spend_repaid_mode = 'cash'
     AND (SELECT value FROM app_settings WHERE key = 'petty_cash_slips_enabled') = 'true' THEN
    v_amount := COALESCE(NEW.spend_claim_amount, NEW.total_estimated_amount);
    -- You cannot hand over notes that are not there.
    IF pc_box_add('payback', -v_amount, NEW.pr_number || ' ticket spend repaid in cash', NULL, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS pc_box_ticket_repay ON purchase_requests;
CREATE TRIGGER pc_box_ticket_repay AFTER UPDATE OF spend_repaid_on ON purchase_requests
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_ticket_repay();
