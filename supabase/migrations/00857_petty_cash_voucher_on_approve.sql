-- Migration 00857: the Tally voucher number is now recorded while approving, so an approved line
-- must stay correctable. Reopening a line, or cancelling a box spend, no longer stops at a voucher
-- number: the number is cleared (the audit trail keeps it) and Accounts reverses the Tally entry.
-- Rollback: restore pc_reopen_line (00849) and pc_cancel_box_spend (00847).

CREATE OR REPLACE FUNCTION pc_reopen_line(p_line_id UUID, p_user UUID, p_reason TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l petty_cash_slip_lines%ROWTYPE;
  s petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  SELECT * INTO s FROM petty_cash_slips WHERE id = l.slip_id FOR UPDATE;
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id FOR UPDATE;
  IF l.status <> 'accepted' OR s.kind = 'box' OR s.status = 'cancelled' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF s.paid_back_at IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_PAID_BACK'; END IF;
  IF s.person_id = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  IF btrim(COALESCE(p_reason,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF l.kind = 'return' AND l.return_via = 'cash' THEN
    IF pc_box_add('cancel', -l.amount, s.slip_number || ' returned cash reopened: ' || btrim(p_reason), s.id, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
  UPDATE petty_cash_slip_lines SET status = 'sent', head_id = NULL, review_note = btrim(p_reason),
    reviewed_by = NULL, reviewed_at = NULL, voucher_no = NULL, posted_by = NULL, posted_at = NULL
  WHERE id = p_line_id;
  -- Any admin approval was for the old figure.
  UPDATE petty_cash_slips SET payback_approval = 'none' WHERE id = l.slip_id;
  RETURN pc_refresh_slip(l.slip_id);
END $$;

CREATE OR REPLACE FUNCTION pc_cancel_box_spend(p_slip_id UUID, p_user UUID, p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.kind <> 'box' OR v.status NOT IN ('waiting_admin','ready','cleared') THEN
    RAISE EXCEPTION 'SLIP_CHANGED';
  END IF;
  IF btrim(COALESCE(p_reason,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  PERFORM 1 FROM petty_cash_slip_lines WHERE slip_id = p_slip_id FOR UPDATE;
  IF v.given_at IS NOT NULL THEN
    PERFORM pc_box_add('cancel', v.amount, v.slip_number || ' cancelled: ' || btrim(p_reason), v.id, NULL);
  END IF;
  UPDATE petty_cash_slips SET status = 'cancelled', decision_note = btrim(p_reason), cleared_at = NULL WHERE id = p_slip_id;
  UPDATE petty_cash_slip_lines SET status = 'draft', voucher_no = NULL, posted_by = NULL, posted_at = NULL
  WHERE slip_id = p_slip_id;
END $$;
