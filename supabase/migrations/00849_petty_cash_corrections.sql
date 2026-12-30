-- Migration 00849: petty cash corrections — cancel a wrong handover, reopen an accepted line, and
-- count the box. Nothing is deleted: each correction needs a reason and leaves its own entry in the
-- box history.
-- Rollback: drop pc_cancel_slip, pc_reopen_line, pc_box_count, pc_box_count_decide and
--   petty_cash_box_counts; restore the box ledger kind check from 00847 (after removing 'count' rows).

ALTER TABLE petty_cash_box_ledger DROP CONSTRAINT IF EXISTS petty_cash_box_ledger_kind_check;
ALTER TABLE petty_cash_box_ledger ADD CONSTRAINT petty_cash_box_ledger_kind_check
  CHECK (kind IN ('opening','topup','slip','return','payback','vendor','cancel','count'));

CREATE TABLE IF NOT EXISTS petty_cash_box_counts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  counted       NUMERIC(12,2) NOT NULL CHECK (counted >= 0),
  expected      NUMERIC(12,2) NOT NULL,
  reason        TEXT,
  status        VARCHAR(10) NOT NULL CHECK (status IN ('matched','waiting','approved','rejected')),
  counted_by    UUID NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by    UUID REFERENCES users(id),
  decided_at    TIMESTAMPTZ,
  decision_note TEXT
);
-- One difference waiting at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_box_count_waiting ON petty_cash_box_counts ((true)) WHERE status = 'waiting';
ALTER TABLE petty_cash_box_counts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Accounts and admin read petty_cash_box_counts" ON petty_cash_box_counts;
CREATE POLICY "Accounts and admin read petty_cash_box_counts" ON petty_cash_box_counts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users u WHERE u.auth_id = auth.uid() AND u.role IN ('admin','accounts')));
GRANT SELECT ON petty_cash_box_counts TO authenticated;
GRANT ALL ON petty_cash_box_counts TO service_role;

-- Money that was recorded as given but should not have been (wrong person or amount, entered twice,
-- never received). Only while no bill or return on it has been accepted.
CREATE OR REPLACE FUNCTION pc_cancel_slip(p_slip_id UUID, p_user UUID, p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.kind <> 'cash' OR v.status NOT IN ('with_person','sent') OR v.paid_back_at IS NOT NULL THEN
    RAISE EXCEPTION 'SLIP_CHANGED';
  END IF;
  IF v.person_id = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  IF btrim(COALESCE(p_reason,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  PERFORM 1 FROM petty_cash_slip_lines WHERE slip_id = p_slip_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM petty_cash_slip_lines WHERE slip_id = p_slip_id AND status = 'accepted') THEN
    RAISE EXCEPTION 'HAS_ACCEPTED';
  END IF;
  -- A transfer never came out of the box, so only cash goes back into it.
  IF v.method = 'cash' AND v.given_at IS NOT NULL THEN
    PERFORM pc_box_add('cancel', v.amount, v.slip_number || ' cancelled: ' || btrim(p_reason), v.id, NULL);
  END IF;
  UPDATE petty_cash_slips SET status = 'cancelled', decision_note = btrim(p_reason) WHERE id = p_slip_id;
  -- Nothing on a cancelled slip is left waiting to be checked.
  UPDATE petty_cash_slip_lines SET status = 'draft' WHERE slip_id = p_slip_id;
END $$;

-- An accepted line goes back to "to check", so it can be given another head or sent back.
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
  IF l.voucher_no IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_POSTED'; END IF;
  IF s.paid_back_at IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_PAID_BACK'; END IF;
  IF s.person_id = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  IF btrim(COALESCE(p_reason,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF l.kind = 'return' AND l.return_via = 'cash' THEN
    IF pc_box_add('cancel', -l.amount, s.slip_number || ' returned cash reopened: ' || btrim(p_reason), s.id, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
  UPDATE petty_cash_slip_lines SET status = 'sent', head_id = NULL, review_note = btrim(p_reason),
    reviewed_by = NULL, reviewed_at = NULL WHERE id = p_line_id;
  -- Any admin approval was for the old figure.
  UPDATE petty_cash_slips SET payback_approval = 'none' WHERE id = l.slip_id;
  RETURN pc_refresh_slip(l.slip_id);
END $$;

-- Count the notes. A difference by Accounts waits for an admin; an admin's own count applies at once.
CREATE OR REPLACE FUNCTION pc_box_count(p_counted NUMERIC, p_reason TEXT, p_user UUID, p_is_admin BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_expected NUMERIC(12,2); v_status TEXT; v_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_box'));
  SELECT balance_after INTO v_expected FROM petty_cash_box_ledger ORDER BY seq DESC LIMIT 1;
  v_expected := COALESCE(v_expected, 0);
  IF p_counted <> v_expected AND btrim(COALESCE(p_reason,'')) = '' THEN RAISE EXCEPTION 'COUNT_REASON'; END IF;
  v_status := CASE WHEN p_counted = v_expected THEN 'matched' WHEN p_is_admin THEN 'approved' ELSE 'waiting' END;
  INSERT INTO petty_cash_box_counts (counted, expected, reason, status, counted_by, decided_by, decided_at)
  VALUES (p_counted, v_expected, NULLIF(btrim(COALESCE(p_reason,'')),''), v_status, p_user,
    CASE WHEN v_status = 'approved' THEN p_user END, CASE WHEN v_status = 'approved' THEN NOW() END)
  RETURNING id INTO v_id;
  IF v_status = 'approved' THEN
    PERFORM pc_box_add('count', p_counted - v_expected, 'Box count: ' || btrim(p_reason), NULL, NULL);
  END IF;
  RETURN jsonb_build_object('id', v_id, 'status', v_status, 'expected', v_expected);
END $$;

-- The admin's decision applies the difference found, so money moved since the count still counts.
CREATE OR REPLACE FUNCTION pc_box_count_decide(p_id UUID, p_admin UUID, p_approve BOOLEAN, p_note TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c petty_cash_box_counts%ROWTYPE;
BEGIN
  SELECT * INTO c FROM petty_cash_box_counts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'waiting' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF c.counted_by = p_admin THEN RAISE EXCEPTION 'SELF_DECIDE'; END IF;
  UPDATE petty_cash_box_counts SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    decided_by = p_admin, decided_at = NOW(), decision_note = p_note WHERE id = p_id;
  IF p_approve THEN
    IF pc_box_add('count', c.counted - c.expected, 'Box count: ' || c.reason, NULL, NULL) < 0 THEN
      RAISE EXCEPTION 'BOX_SHORT';
    END IF;
  END IF;
END $$;

REVOKE ALL ON FUNCTION pc_cancel_slip(UUID,UUID,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_reopen_line(UUID,UUID,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_box_count(NUMERIC,TEXT,UUID,BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_box_count_decide(UUID,UUID,BOOLEAN,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_cancel_slip(UUID,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION pc_reopen_line(UUID,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION pc_box_count(NUMERIC,TEXT,UUID,BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION pc_box_count_decide(UUID,UUID,BOOLEAN,TEXT) TO service_role;
