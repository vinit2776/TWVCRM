-- Migration 00844: cash paid to vendors comes out of the petty cash box.
-- Covers bill payments recorded in cash (single and batch), their reversal, and PO advances
-- released in cash and later undone. Triggers, so no payment path can skip the box. Nothing is
-- recorded while petty_cash_slips_enabled is off: the old per-person books are still in use then.
-- Rollback: DROP the two triggers and pc_box_on_vendor_payment / pc_box_on_po_advance,
--   drop the two ledger columns and restore the kind check from 00843.

ALTER TABLE petty_cash_box_ledger
  ADD COLUMN IF NOT EXISTS bill_payment_id UUID,
  ADD COLUMN IF NOT EXISTS po_id UUID;
ALTER TABLE petty_cash_box_ledger DROP CONSTRAINT IF EXISTS petty_cash_box_ledger_kind_check;
ALTER TABLE petty_cash_box_ledger ADD CONSTRAINT petty_cash_box_ledger_kind_check
  CHECK (kind IN ('opening','topup','slip','return','payback','vendor'));

CREATE OR REPLACE FUNCTION pc_box_vendor(p_amount NUMERIC, p_description TEXT, p_payment_id UUID, p_po_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_balance NUMERIC(12,2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_box'));
  SELECT balance_after INTO v_balance FROM petty_cash_box_ledger ORDER BY seq DESC LIMIT 1;
  INSERT INTO petty_cash_box_ledger (kind, amount, balance_after, description, bill_payment_id, po_id)
  VALUES ('vendor', p_amount, COALESCE(v_balance, 0) + p_amount, p_description, p_payment_id, p_po_id);
END $$;

CREATE OR REPLACE FUNCTION pc_box_on_vendor_payment() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_bill TEXT; v_taken NUMERIC(12,2);
BEGIN
  IF NEW.payment_mode <> 'cash' THEN RETURN NULL; END IF;
  SELECT bill_number INTO v_bill FROM vendor_bills WHERE id = NEW.bill_id;
  IF TG_OP = 'INSERT' THEN
    -- A payment that names a book was debited from that book, not from the box.
    IF NEW.petty_cash_book_id IS NULL AND EXISTS
       (SELECT 1 FROM app_settings WHERE key = 'petty_cash_slips_enabled' AND value = 'true') THEN
      PERFORM pc_box_vendor(-NEW.amount, 'Vendor bill ' || COALESCE(v_bill,'') || ' paid in cash', NEW.id, NULL);
    END IF;
  ELSIF NEW.reversed_at IS NOT NULL AND OLD.reversed_at IS NULL THEN
    SELECT COALESCE(SUM(amount), 0) INTO v_taken FROM petty_cash_box_ledger WHERE bill_payment_id = NEW.id;
    IF v_taken < 0 THEN
      PERFORM pc_box_vendor(-v_taken, 'Cash payment on bill ' || COALESCE(v_bill,'') || ' reversed', NEW.id, NULL);
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS pc_box_vendor_payment ON vendor_bill_payments;
CREATE TRIGGER pc_box_vendor_payment AFTER INSERT OR UPDATE OF reversed_at ON vendor_bill_payments
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_vendor_payment();

-- A PO advance released in cash. Applying it to a bill later is mode 'advance', so it is not
-- counted twice.
CREATE OR REPLACE FUNCTION pc_box_on_po_advance() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_taken NUMERIC(12,2);
BEGIN
  IF NEW.advance_status::text = 'processed' AND OLD.advance_status::text IS DISTINCT FROM 'processed' THEN
    IF NEW.advance_payment_mode::text = 'cash' AND COALESCE(NEW.advance_amount, 0) > 0 AND EXISTS
       (SELECT 1 FROM app_settings WHERE key = 'petty_cash_slips_enabled' AND value = 'true') THEN
      PERFORM pc_box_vendor(-NEW.advance_amount, 'Advance on ' || NEW.po_number || ' paid in cash', NULL, NEW.id);
    END IF;
  ELSIF OLD.advance_status::text = 'processed' AND NEW.advance_status::text IS DISTINCT FROM 'processed' THEN
    SELECT COALESCE(SUM(amount), 0) INTO v_taken FROM petty_cash_box_ledger WHERE po_id = NEW.id;
    IF v_taken < 0 THEN
      PERFORM pc_box_vendor(-v_taken, 'Cash advance on ' || NEW.po_number || ' undone', NULL, NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS pc_box_po_advance ON purchase_orders;
CREATE TRIGGER pc_box_po_advance AFTER UPDATE OF advance_status ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_po_advance();

REVOKE ALL ON FUNCTION pc_box_vendor(NUMERIC,TEXT,UUID,UUID) FROM PUBLIC, anon, authenticated;
