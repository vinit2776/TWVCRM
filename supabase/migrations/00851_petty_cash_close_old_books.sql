-- Migration 00851: close the old petty cash books for good. No rows of the old books are removed.
-- APPLY ONLY AFTER the code that goes with it is deployed: the previous code reads
-- petty_cash_slips_enabled and would fall back to the old screens without it.
-- Rollback: drop the pc_old_books_closed triggers, restore the functions from 00740, and set
-- app_settings.petty_cash_slips_enabled back to 'true'.

-- 1. Say what these tables are, where anyone looking at the database will see it.
COMMENT ON TABLE petty_cash_books      IS 'LEGACY (closed Dec 2026). Old per-person petty cash books. Current petty cash: petty_cash_slips and petty_cash_box_ledger. Changed only when an old cash vendor payment is reversed.';
COMMENT ON TABLE petty_cash_ledger     IS 'LEGACY (closed Dec 2026). Ledger of the old per-person books. The cash box is petty_cash_box_ledger.';
COMMENT ON TABLE petty_cash_entries    IS 'LEGACY, read-only (closed Dec 2026). Old expenses. New spends are petty_cash_slip_lines.';
COMMENT ON TABLE petty_cash_requests   IS 'LEGACY, read-only (closed Dec 2026). Old fund requests. Cash is now given on petty_cash_slips.';
COMMENT ON TABLE petty_cash_approvals  IS 'LEGACY, read-only (closed Dec 2026). Approval history of the old books.';
COMMENT ON TABLE petty_cash_categories IS 'LEGACY, read-only (closed Dec 2026). Old categories. Spends now use petty_cash_heads.';
COMMENT ON TABLE petty_cash_attachments IS 'Bill photos. In use for petty_cash_slip_lines; entry_id and request_id rows belong to the closed old books.';

-- 2. Refuse new rows and changes of money or status. Deletes and reference clean-up stay possible.
CREATE OR REPLACE FUNCTION pc_old_books_closed() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'OLD_PETTY_CASH_CLOSED: % belongs to the closed petty cash books', TG_TABLE_NAME;
END $$;

DROP TRIGGER IF EXISTS pc_old_books_closed ON petty_cash_entries;
CREATE TRIGGER pc_old_books_closed BEFORE INSERT OR UPDATE OF status, amount, book_id ON petty_cash_entries
  FOR EACH ROW EXECUTE FUNCTION pc_old_books_closed();
DROP TRIGGER IF EXISTS pc_old_books_closed ON petty_cash_requests;
CREATE TRIGGER pc_old_books_closed BEFORE INSERT OR UPDATE OF status, amount_requested, book_id ON petty_cash_requests
  FOR EACH ROW EXECUTE FUNCTION pc_old_books_closed();
DROP TRIGGER IF EXISTS pc_old_books_closed ON petty_cash_approvals;
CREATE TRIGGER pc_old_books_closed BEFORE INSERT OR UPDATE ON petty_cash_approvals
  FOR EACH ROW EXECUTE FUNCTION pc_old_books_closed();
DROP TRIGGER IF EXISTS pc_old_books_closed ON petty_cash_categories;
CREATE TRIGGER pc_old_books_closed BEFORE INSERT OR UPDATE ON petty_cash_categories
  FOR EACH ROW EXECUTE FUNCTION pc_old_books_closed();

-- 3. Functions and settings nothing calls or reads any more.
DO $$
DECLARE f REGPROCEDURE;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('pc_approve_entry', 'pc_reject_entry', 'pc_issue_request', 'pc_debit_book')
  LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
END $$;

DELETE FROM app_settings
 WHERE key IN ('petty_cash_slips_enabled', 'petty_cash_second_approval_amount', 'petty_cash_receipt_nudge_amount');
