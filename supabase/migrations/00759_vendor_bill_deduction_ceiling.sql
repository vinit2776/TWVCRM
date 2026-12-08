-- ============================================================
-- Migration 00759: vendor bill deductions reach the payable ceiling
-- ============================================================
-- PR 4a of the vendor bill deductions work (see 00757). A bill's payable ceiling was
--   approved_amount (or total_amount) + gst_amount.
-- Accepted deductions (credit notes, discounts, damage recoveries) now lower it:
--   ceiling = max(0, approved base + GST - deduction_amount - deduction_gst)
--
-- vendor_bills.deduction_amount / deduction_gst are a SNAPSHOT of the accepted deductions,
-- written when the bill is approved. They can't drift afterwards: decisions lock once a bill
-- is approved, and a new claim sends it back to pending (the next approval re-snapshots).
-- Bills with no deductions keep 0/0, so their ceiling is exactly what it was.
--
-- The three functions below are re-created unchanged EXCEPT that they call
-- vendor_bill_payable_ceiling() instead of the inline expression, so a payment, a reversal
-- and an advance all agree on what "fully paid" means. Bodies are copied from 00740 / 00721.
--
-- Rollback: re-apply the bodies from 00740 (reverse_vendor_bill_payment) and 00721
-- (apply_po_advance, unwind_bill_advance_credit), then
--   DROP FUNCTION vendor_bill_payable_ceiling(vendor_bills);
--   ALTER TABLE vendor_bills DROP COLUMN deduction_amount, DROP COLUMN deduction_gst;

ALTER TABLE vendor_bills
  ADD COLUMN IF NOT EXISTS deduction_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (deduction_amount >= 0),
  ADD COLUMN IF NOT EXISTS deduction_gst    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (deduction_gst >= 0);

COMMENT ON COLUMN vendor_bills.deduction_amount IS
  'Snapshot, taken at approval, of accepted deductions (amount before GST) from vendor_bill_deductions. Lowers the payable ceiling.';
COMMENT ON COLUMN vendor_bills.deduction_gst IS
  'Snapshot, taken at approval, of the GST on accepted deductions. Lowers the payable ceiling.';

-- The one definition of what a bill can be paid up to.
CREATE OR REPLACE FUNCTION vendor_bill_payable_ceiling(b vendor_bills) RETURNS NUMERIC
LANGUAGE sql IMMUTABLE
AS $$
  SELECT GREATEST(
    0,
    COALESCE(b.approved_amount, b.total_amount, 0) + COALESCE(b.gst_amount, 0)
      - COALESCE(b.deduction_amount, 0) - COALESCE(b.deduction_gst, 0)
  );
$$;

CREATE OR REPLACE FUNCTION reverse_vendor_bill_payment(
  p_payment_id UUID,
  p_actor      UUID,
  p_reason     TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pay        vendor_bill_payments%ROWTYPE;
  v_bill       vendor_bills%ROWTYPE;
  v_new_paid   NUMERIC(12,2);
  v_ceiling    NUMERIC(12,2);
  v_status     TEXT;
  v_last       vendor_bill_payments%ROWTYPE;
  v_tds_total  NUMERIC(12,2);
  v_pc_credit  NUMERIC(12,2) := 0;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;

  SELECT * INTO v_pay FROM vendor_bill_payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;

  -- Lock the bill first, then re-read the payment, so two concurrent reversals
  -- of the same payment serialise on the bill row.
  SELECT * INTO v_bill FROM vendor_bills WHERE id = v_pay.bill_id FOR UPDATE;
  SELECT * INTO v_pay FROM vendor_bill_payments WHERE id = p_payment_id;
  IF v_pay.reversed_at IS NOT NULL THEN RAISE EXCEPTION 'PAYMENT_ALREADY_REVERSED'; END IF;

  -- A deposited TDS entry is tied to a filed challan; undoing the payment would
  -- leave the challan depositing tax that was never deducted.
  IF EXISTS (
    SELECT 1 FROM vendor_bill_tds
    WHERE payment_id = p_payment_id AND reversed_at IS NULL AND status = 'deposited'
  ) THEN
    RAISE EXCEPTION 'TDS_DEPOSITED';
  END IF;

  SELECT COALESCE(SUM(tds_amount), 0) INTO v_tds_total
  FROM vendor_bill_tds WHERE payment_id = p_payment_id AND reversed_at IS NULL;

  UPDATE vendor_bill_payments
     SET reversed_at = now(), reversed_by = p_actor, reversal_reason = btrim(p_reason)
   WHERE id = p_payment_id;

  UPDATE vendor_bill_tds SET reversed_at = now()
   WHERE payment_id = p_payment_id AND reversed_at IS NULL;

  -- Cash payments debited a petty cash book when they were recorded.
  IF v_pay.payment_mode = 'cash' AND v_pay.petty_cash_book_id IS NOT NULL THEN
    PERFORM set_config('pc.kind', 'vendor_reversal', true);
    PERFORM set_config('pc.user_id', COALESCE(p_actor::text, ''), true);
    PERFORM set_config('pc.note', 'Vendor bill payment reversed', true);
    UPDATE petty_cash_books
       SET current_balance = current_balance + v_pay.amount
     WHERE id = v_pay.petty_cash_book_id;
    PERFORM set_config('pc.kind', '', true);
    PERFORM set_config('pc.user_id', '', true);
    PERFORM set_config('pc.note', '', true);
    v_pc_credit := v_pay.amount;
  END IF;

  v_new_paid := GREATEST(COALESCE(v_bill.amount_paid, 0) - v_pay.amount, 0);
  v_ceiling  := vendor_bill_payable_ceiling(v_bill);
  v_status   := CASE
                  WHEN v_new_paid >= v_ceiling - 0.01 AND v_new_paid > 0 THEN 'paid'
                  WHEN v_new_paid > 0.005 THEN 'partially_paid'
                  ELSE 'unpaid'
                END;

  -- The bill's denormalised "last payment" columns point at the newest payment
  -- that is still standing.
  SELECT * INTO v_last FROM vendor_bill_payments
   WHERE bill_id = v_bill.id AND reversed_at IS NULL
   ORDER BY payment_date DESC, created_at DESC LIMIT 1;

  UPDATE vendor_bills SET
    amount_paid       = v_new_paid,
    payment_status    = v_status::bill_payment_status,
    payment_mode      = v_last.payment_mode,
    payment_reference = v_last.payment_reference,
    payment_date      = v_last.payment_date,
    -- A cheque signature belongs to the cheque payment it signed; once no cheque
    -- payment stands, the signature is void too.
    cheque_signed_at  = CASE WHEN v_last.payment_mode = 'cheque' THEN v_bill.cheque_signed_at ELSE NULL END,
    cheque_signed_by  = CASE WHEN v_last.payment_mode = 'cheque' THEN v_bill.cheque_signed_by ELSE NULL END
  WHERE id = v_bill.id;

  RETURN jsonb_build_object(
    'bill_id', v_bill.id,
    'amount_reversed', v_pay.amount,
    'amount_paid', v_new_paid,
    'payment_status', v_status,
    'petty_cash_credited', v_pc_credit,
    'tds_reversed', v_tds_total,
    'previous', jsonb_build_object(
      'amount_paid', v_bill.amount_paid,
      'payment_status', v_bill.payment_status
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION apply_po_advance(
  p_bill_id UUID,
  p_amount  NUMERIC,
  p_actor   UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po_id       UUID;
  v_po          purchase_orders%ROWTYPE;
  v_bill        vendor_bills%ROWTYPE;
  v_unused      NUMERIC(12,2);
  v_ceiling     NUMERIC(12,2);
  v_outstanding NUMERIC(12,2);
  v_new_paid    NUMERIC(12,2);
  v_status      TEXT;
  v_pay_id      UUID;
BEGIN
  SELECT po_id INTO v_po_id FROM vendor_bills WHERE id = p_bill_id;
  IF v_po_id IS NULL THEN RAISE EXCEPTION 'NO_PO'; END IF;

  -- PO first, then the bill: every apply on the same PO serialises here.
  SELECT * INTO v_po FROM purchase_orders WHERE id = v_po_id FOR UPDATE;
  SELECT * INTO v_bill FROM vendor_bills WHERE id = p_bill_id FOR UPDATE;

  IF v_bill.approval_status::text <> 'approved' THEN RAISE EXCEPTION 'BILL_NOT_APPROVED'; END IF;
  IF v_po.advance_status <> 'processed' THEN RAISE EXCEPTION 'ADVANCE_NOT_PROCESSED'; END IF;
  IF v_po.advance_payment_reference IS NULL OR length(btrim(v_po.advance_payment_reference)) = 0 THEN
    RAISE EXCEPTION 'ADVANCE_NO_REFERENCE';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'AMOUNT_INVALID'; END IF;

  v_unused := po_advance_unused(v_po_id);
  IF p_amount > v_unused + 0.005 THEN RAISE EXCEPTION 'EXCEEDS_UNUSED_ADVANCE'; END IF;

  v_ceiling     := vendor_bill_payable_ceiling(v_bill);
  v_outstanding := v_ceiling - COALESCE(v_bill.amount_paid, 0);
  IF p_amount > v_outstanding + 0.005 THEN RAISE EXCEPTION 'EXCEEDS_BILL_OUTSTANDING'; END IF;

  INSERT INTO vendor_bill_payments (
    bill_id, amount, payment_mode, payment_reference, payment_date, notes, recorded_by, advance_po_id
  ) VALUES (
    p_bill_id, p_amount, 'advance', v_po.advance_payment_reference,
    COALESCE(v_po.advance_payment_date, CURRENT_DATE),
    'Advance from ' || v_po.po_number || ' applied', p_actor, v_po_id
  ) RETURNING id INTO v_pay_id;

  v_new_paid := COALESCE(v_bill.amount_paid, 0) + p_amount;
  v_status   := CASE
                  WHEN v_new_paid >= v_ceiling - 0.01 THEN 'paid'
                  WHEN v_new_paid > 0.005 THEN 'partially_paid'
                  ELSE 'unpaid'
                END;

  UPDATE vendor_bills SET
    amount_paid       = v_new_paid,
    payment_status    = v_status::bill_payment_status,
    payment_mode      = 'advance',
    payment_reference = v_po.advance_payment_reference,
    payment_date      = COALESCE(v_po.advance_payment_date, CURRENT_DATE)
  WHERE id = p_bill_id;

  RETURN jsonb_build_object(
    'payment_id', v_pay_id,
    'po_number', v_po.po_number,
    'amount_applied', p_amount,
    'amount_paid', v_new_paid,
    'payment_status', v_status,
    'advance_unused_after', v_unused - p_amount,
    'previous', jsonb_build_object('amount_paid', v_bill.amount_paid, 'payment_status', v_bill.payment_status)
  );
END;
$$;

CREATE OR REPLACE FUNCTION unwind_bill_advance_credit(
  p_bill_id UUID,
  p_actor   UUID,
  p_reason  TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bill     vendor_bills%ROWTYPE;
  v_lines    NUMERIC(12,2);
  v_credit   NUMERIC(12,2);
  v_new_paid NUMERIC(12,2);
  v_ceiling  NUMERIC(12,2);
  v_status   TEXT;
  v_last     vendor_bill_payments%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_bill FROM vendor_bills WHERE id = p_bill_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BILL_NOT_FOUND'; END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_lines
    FROM vendor_bill_payments WHERE bill_id = p_bill_id AND reversed_at IS NULL;
  v_credit := COALESCE(v_bill.amount_paid, 0) - v_lines;
  IF v_credit <= 0.005 THEN RAISE EXCEPTION 'NO_CREDIT'; END IF;

  v_new_paid := v_lines;
  v_ceiling  := vendor_bill_payable_ceiling(v_bill);
  v_status   := CASE
                  WHEN v_new_paid >= v_ceiling - 0.01 AND v_new_paid > 0 THEN 'paid'
                  WHEN v_new_paid > 0.005 THEN 'partially_paid'
                  ELSE 'unpaid'
                END;

  -- The bill's "last payment" columns point at the newest payment that still stands (none: cleared).
  SELECT * INTO v_last FROM vendor_bill_payments
   WHERE bill_id = p_bill_id AND reversed_at IS NULL
   ORDER BY payment_date DESC, created_at DESC LIMIT 1;

  UPDATE vendor_bills SET
    amount_paid       = v_new_paid,
    payment_status    = v_status::bill_payment_status,
    payment_mode      = v_last.payment_mode,
    payment_reference = v_last.payment_reference,
    payment_date      = v_last.payment_date
  WHERE id = p_bill_id;

  RETURN jsonb_build_object(
    'bill_id', p_bill_id, 'credit_removed', v_credit, 'amount_paid', v_new_paid, 'payment_status', v_status,
    'previous', jsonb_build_object('amount_paid', v_bill.amount_paid, 'payment_status', v_bill.payment_status)
  );
END;
$$;
