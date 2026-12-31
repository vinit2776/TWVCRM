-- Migration 00852: two fixes to what leaves the petty cash box.
-- 1. 00851 deleted app_settings.petty_cash_slips_enabled, but three triggers (00844, 00848) still
--    asked for it to be 'true', so cash vendor payments, cash PO advances and cash ticket
--    repayments stopped touching the box. Same functions, without that check.
-- 2. A vendor bill payment's amount includes any TDS held back (the bill counts it as settled),
-- but the vendor receives amount minus TDS. 00844 took the full amount from the box. The TDS row
-- is written just after the payment row, so a second ledger line puts the TDS back. A reversal
-- already returns the sum of a payment's lines, so it returns the net.
-- Rollback: DROP TRIGGER pc_box_vendor_tds ON vendor_bill_tds; DROP FUNCTION pc_box_on_vendor_tds.

CREATE OR REPLACE FUNCTION pc_box_on_vendor_payment() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_bill TEXT; v_taken NUMERIC(12,2);
BEGIN
  IF NEW.payment_mode <> 'cash' THEN RETURN NULL; END IF;
  SELECT bill_number INTO v_bill FROM vendor_bills WHERE id = NEW.bill_id;
  IF TG_OP = 'INSERT' THEN
    -- A payment that names a book was debited from that book, not from the box.
    IF NEW.petty_cash_book_id IS NULL THEN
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

CREATE OR REPLACE FUNCTION pc_box_on_po_advance() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_taken NUMERIC(12,2);
BEGIN
  IF NEW.advance_status::text = 'processed' AND OLD.advance_status::text IS DISTINCT FROM 'processed' THEN
    IF NEW.advance_payment_mode::text = 'cash' AND COALESCE(NEW.advance_amount, 0) > 0 THEN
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

CREATE OR REPLACE FUNCTION pc_box_on_ticket_repay() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_amount NUMERIC(12,2);
BEGIN
  IF NEW.spend_repaid_on IS NOT NULL AND OLD.spend_repaid_on IS NULL AND NEW.spend_repaid_mode = 'cash' THEN
    v_amount := COALESCE(NEW.spend_claim_amount, NEW.total_estimated_amount);
    -- You cannot hand over notes that are not there.
    IF pc_box_add('payback', -v_amount, NEW.pr_number || ' ticket spend repaid in cash', NULL, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION pc_box_on_vendor_tds() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_bill TEXT;
BEGIN
  IF NEW.payment_id IS NULL OR NEW.reversed_at IS NOT NULL THEN RETURN NULL; END IF;
  -- Only payments that actually came out of the box.
  IF NOT EXISTS (SELECT 1 FROM petty_cash_box_ledger WHERE bill_payment_id = NEW.payment_id AND amount < 0) THEN
    RETURN NULL;
  END IF;
  SELECT bill_number INTO v_bill FROM vendor_bills WHERE id = NEW.bill_id;
  PERFORM pc_box_vendor(NEW.tds_amount, 'TDS held back on bill ' || COALESCE(v_bill,'') || ', not paid in cash', NEW.payment_id, NULL);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS pc_box_vendor_tds ON vendor_bill_tds;
CREATE TRIGGER pc_box_vendor_tds AFTER INSERT ON vendor_bill_tds
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_vendor_tds();

-- Any such payment already recorded (none in production on 2026-12-31).
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT t.payment_id, t.tds_amount, b.bill_number
      FROM vendor_bill_tds t
      JOIN vendor_bill_payments p ON p.id = t.payment_id AND p.reversed_at IS NULL
      JOIN vendor_bills b ON b.id = t.bill_id
     WHERE t.reversed_at IS NULL
       AND EXISTS (SELECT 1 FROM petty_cash_box_ledger l WHERE l.bill_payment_id = t.payment_id AND l.amount < 0)
       AND NOT EXISTS (SELECT 1 FROM petty_cash_box_ledger l WHERE l.bill_payment_id = t.payment_id AND l.amount > 0)
  LOOP
    PERFORM pc_box_vendor(r.tds_amount, 'TDS held back on bill ' || r.bill_number || ', not paid in cash', r.payment_id, NULL);
  END LOOP;
END $$;
