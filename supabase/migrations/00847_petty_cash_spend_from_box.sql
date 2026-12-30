-- Migration 00847: "Spend from box". Accounts pay something straight out of the cash box, with no
-- slip to a person and no admin check of the bill. Stored as a slip of kind 'box' with one line, so
-- the monthly limit, admin approval past it, Tally posting and attachments work unchanged.
-- Rollback: drop pc_create_box_spend / pc_cancel_box_spend, restore pc_hand_slip (00839) and
-- pc_box_on_slip (00843), and the two kind checks (after removing 'box' and 'cancel' rows).

ALTER TABLE petty_cash_slips DROP CONSTRAINT IF EXISTS petty_cash_slips_kind_check;
ALTER TABLE petty_cash_slips ADD CONSTRAINT petty_cash_slips_kind_check CHECK (kind IN ('cash','claim','box'));

ALTER TABLE petty_cash_box_ledger DROP CONSTRAINT IF EXISTS petty_cash_box_ledger_kind_check;
ALTER TABLE petty_cash_box_ledger ADD CONSTRAINT petty_cash_box_ledger_kind_check
  CHECK (kind IN ('opening','topup','slip','return','payback','vendor','cancel'));

-- The box trigger: a direct spend says what it was for, and needs the notes to be there.
CREATE OR REPLACE FUNCTION pc_box_on_slip() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_balance NUMERIC;
BEGIN
  IF NEW.method = 'cash' AND NEW.amount > 0 AND NEW.given_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.given_at IS NULL) THEN
    v_balance := pc_box_add('slip', -NEW.amount,
      CASE WHEN NEW.kind = 'box' THEN NEW.slip_number || ' spent from box: ' || NEW.purpose
           ELSE NEW.slip_number || ' given to ' || NEW.person_name END, NEW.id, NULL);
    IF NEW.kind = 'box' AND v_balance < 0 THEN RAISE EXCEPTION 'BOX_SHORT'; END IF;
  END IF;
  IF NEW.payback_method = 'cash' AND NEW.paid_back_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.paid_back_at IS NULL) THEN
    -- You cannot hand over notes that are not there.
    IF pc_box_add('payback', -NEW.payback_amount, NEW.slip_number || ' paid back to ' || NEW.person_name, NEW.id, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION pc_create_box_spend(
  p_amount NUMERIC, p_purpose TEXT, p_head_id UUID, p_has_bill BOOLEAN, p_user UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_budget NUMERIC(12,2);
  v_over   NUMERIC(12,2);
  v_id     UUID;
  v_line   UUID;
  v_number TEXT;
  v_today  DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF p_head_id IS NULL THEN RAISE EXCEPTION 'HEAD_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_slip_budget'));
  SELECT COALESCE(NULLIF(value,'')::numeric, 0) INTO v_budget FROM app_settings WHERE key = 'petty_cash_monthly_budget';
  v_over := p_amount - (COALESCE(v_budget, 0) - pc_slip_month_used());
  v_number := 'PCS-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' ||
              lpad(nextval('petty_cash_slip_seq')::text, 4, '0');
  INSERT INTO petty_cash_slips (slip_number, person_id, person_name, amount, purpose, method, status, due_date,
    over_budget_by, created_by, given_by, given_at, cleared_at, confirmed_at, kind)
  VALUES (v_number, NULL, 'Spent from box', p_amount, p_purpose, 'cash',
    CASE WHEN v_over > 0 THEN 'waiting_admin' ELSE 'cleared' END, v_today,
    CASE WHEN v_over > 0 THEN v_over END, p_user,
    CASE WHEN v_over > 0 THEN NULL ELSE p_user END,
    CASE WHEN v_over > 0 THEN NULL ELSE NOW() END,
    CASE WHEN v_over > 0 THEN NULL ELSE NOW() END, NOW(), 'box')
  RETURNING id INTO v_id;
  INSERT INTO petty_cash_slip_lines (slip_id, kind, amount, description, no_bill_reason, status, head_id,
    created_by, sent_at, reviewed_by, reviewed_at)
  VALUES (v_id, CASE WHEN p_has_bill THEN 'bill' ELSE 'no_bill' END, p_amount, p_purpose,
    CASE WHEN p_has_bill THEN NULL ELSE 'No bill (spent from box)' END,
    CASE WHEN v_over > 0 THEN 'draft' ELSE 'accepted' END, p_head_id, p_user, NOW(),
    CASE WHEN v_over > 0 THEN NULL ELSE p_user END,
    CASE WHEN v_over > 0 THEN NULL ELSE NOW() END)
  RETURNING id INTO v_line;
  RETURN jsonb_build_object('id', v_id, 'line_id', v_line, 'slip_number', v_number,
    'status', CASE WHEN v_over > 0 THEN 'waiting_admin' ELSE 'cleared' END);
END $$;

-- Handing over an approved slip; for a direct spend this is "I have paid it" and finishes it.
CREATE OR REPLACE FUNCTION pc_hand_slip(p_slip_id UUID, p_user UUID, p_reference TEXT, p_due_date DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.status <> 'ready' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF p_user = v.person_id THEN RAISE EXCEPTION 'SELF_GIVE'; END IF;
  IF v.method <> 'cash' AND btrim(COALESCE(p_reference,'')) = '' THEN RAISE EXCEPTION 'REFERENCE_REQUIRED'; END IF;
  IF v.kind = 'box' THEN
    UPDATE petty_cash_slips SET status = 'cleared', given_by = p_user, given_at = NOW(), cleared_at = NOW()
      WHERE id = p_slip_id;
    UPDATE petty_cash_slip_lines SET status = 'accepted', reviewed_by = p_user, reviewed_at = NOW()
      WHERE slip_id = p_slip_id;
    RETURN;
  END IF;
  UPDATE petty_cash_slips SET status = 'with_person', given_by = p_user, given_at = NOW(),
    reference = NULLIF(btrim(COALESCE(p_reference,'')),''), due_date = p_due_date WHERE id = p_slip_id;
END $$;

-- A wrong entry: the money goes back into the box and the entry stays, marked cancelled.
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
  IF EXISTS (SELECT 1 FROM petty_cash_slip_lines WHERE slip_id = p_slip_id AND voucher_no IS NOT NULL) THEN
    RAISE EXCEPTION 'ALREADY_POSTED';
  END IF;
  IF v.given_at IS NOT NULL THEN
    PERFORM pc_box_add('cancel', v.amount, v.slip_number || ' cancelled: ' || btrim(p_reason), v.id, NULL);
  END IF;
  UPDATE petty_cash_slips SET status = 'cancelled', decision_note = btrim(p_reason), cleared_at = NULL WHERE id = p_slip_id;
  UPDATE petty_cash_slip_lines SET status = 'draft' WHERE slip_id = p_slip_id;
END $$;

REVOKE ALL ON FUNCTION pc_create_box_spend(NUMERIC,TEXT,UUID,BOOLEAN,UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_cancel_box_spend(UUID,UUID,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_create_box_spend(NUMERIC,TEXT,UUID,BOOLEAN,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_cancel_box_spend(UUID,UUID,TEXT) TO service_role;
