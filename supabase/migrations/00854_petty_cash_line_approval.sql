-- Migration 00854: one spend above a set amount (₹5,000) needs an admin or manager to approve it
-- before Accounts can approve it, so before anything is paid back for it. Money handed back is not a
-- spend; a ticket spend was already approved on its ticket; nobody approves their own.
-- A direct spend from the box above the amount waits for an admin, like one past the monthly limit.
-- Rollback: DROP TRIGGER pc_line_approval_gate ON petty_cash_slip_lines; DROP FUNCTION
--   pc_line_approval_gate, pc_approve_line; restore pc_create_box_spend (00847); drop the two columns.

INSERT INTO app_settings (key, value) VALUES ('petty_cash_line_approval_above', '5000')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE petty_cash_slip_lines
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION pc_line_approval_above() RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT NULLIF(value,'')::numeric FROM app_settings WHERE key = 'petty_cash_line_approval_above'), 5000);
$$;

-- Guards every way a line can become accepted.
CREATE OR REPLACE FUNCTION pc_line_approval_gate() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'accepted' AND OLD.status IS DISTINCT FROM 'accepted'
     AND NEW.kind <> 'return' AND NEW.amount > pc_line_approval_above()
     AND NEW.task_spend_pr_id IS NULL AND NEW.approved_at IS NULL
     AND EXISTS (SELECT 1 FROM petty_cash_slips WHERE id = NEW.slip_id AND kind <> 'box') THEN
    RAISE EXCEPTION 'NEEDS_LINE_APPROVAL';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pc_line_approval_gate ON petty_cash_slip_lines;
CREATE TRIGGER pc_line_approval_gate BEFORE UPDATE OF status ON petty_cash_slip_lines
  FOR EACH ROW EXECUTE FUNCTION pc_line_approval_gate();

CREATE OR REPLACE FUNCTION pc_approve_line(p_line_id UUID, p_user UUID, p_approve BOOLEAN, p_note TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l petty_cash_slip_lines%ROWTYPE;
  s petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  SELECT * INTO s FROM petty_cash_slips WHERE id = l.slip_id FOR UPDATE;
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id FOR UPDATE;
  IF l.status <> 'sent' OR l.approved_at IS NOT NULL OR l.kind = 'return'
     OR l.amount <= pc_line_approval_above() OR l.task_spend_pr_id IS NOT NULL THEN
    RAISE EXCEPTION 'SLIP_CHANGED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role IN ('admin','manager')) THEN
    RAISE EXCEPTION 'NOT_APPROVER';
  END IF;
  IF s.person_id = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  IF p_approve THEN
    UPDATE petty_cash_slip_lines SET approved_by = p_user, approved_at = NOW() WHERE id = p_line_id;
  ELSE
    IF btrim(COALESCE(p_note,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
    UPDATE petty_cash_slip_lines SET status = 'sent_back', review_note = btrim(p_note),
      reviewed_by = p_user, reviewed_at = NOW() WHERE id = p_line_id;
  END IF;
  RETURN pc_refresh_slip(l.slip_id);
END $$;

REVOKE ALL ON FUNCTION pc_line_approval_above() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_approve_line(UUID,UUID,BOOLEAN,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_line_approval_above() TO service_role;
GRANT EXECUTE ON FUNCTION pc_approve_line(UUID,UUID,BOOLEAN,TEXT) TO service_role;

CREATE OR REPLACE FUNCTION pc_create_box_spend(
  p_amount NUMERIC, p_purpose TEXT, p_head_id UUID, p_has_bill BOOLEAN, p_user UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_budget NUMERIC(12,2);
  v_over   NUMERIC(12,2);
  v_wait   BOOLEAN;
  v_id     UUID;
  v_line   UUID;
  v_number TEXT;
  v_today  DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF p_head_id IS NULL THEN RAISE EXCEPTION 'HEAD_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_slip_budget'));
  SELECT COALESCE(NULLIF(value,'')::numeric, 0) INTO v_budget FROM app_settings WHERE key = 'petty_cash_monthly_budget';
  v_over := p_amount - (COALESCE(v_budget, 0) - pc_slip_month_used());
  v_wait := v_over > 0 OR p_amount > pc_line_approval_above();
  v_number := 'PCS-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' ||
              lpad(nextval('petty_cash_slip_seq')::text, 4, '0');
  INSERT INTO petty_cash_slips (slip_number, person_id, person_name, amount, purpose, method, status, due_date,
    over_budget_by, created_by, given_by, given_at, cleared_at, confirmed_at, kind)
  VALUES (v_number, NULL, 'Spent from box', p_amount, p_purpose, 'cash',
    CASE WHEN v_wait THEN 'waiting_admin' ELSE 'cleared' END, v_today,
    CASE WHEN v_over > 0 THEN v_over END, p_user,
    CASE WHEN v_wait THEN NULL ELSE p_user END,
    CASE WHEN v_wait THEN NULL ELSE NOW() END,
    CASE WHEN v_wait THEN NULL ELSE NOW() END, NOW(), 'box')
  RETURNING id INTO v_id;
  INSERT INTO petty_cash_slip_lines (slip_id, kind, amount, description, no_bill_reason, status, head_id,
    created_by, sent_at, reviewed_by, reviewed_at)
  VALUES (v_id, CASE WHEN p_has_bill THEN 'bill' ELSE 'no_bill' END, p_amount, p_purpose,
    CASE WHEN p_has_bill THEN NULL ELSE 'No bill (spent from box)' END,
    CASE WHEN v_wait THEN 'draft' ELSE 'accepted' END, p_head_id, p_user, NOW(),
    CASE WHEN v_wait THEN NULL ELSE p_user END,
    CASE WHEN v_wait THEN NULL ELSE NOW() END)
  RETURNING id INTO v_line;
  RETURN jsonb_build_object('id', v_id, 'line_id', v_line, 'slip_number', v_number,
    'status', CASE WHEN v_wait THEN 'waiting_admin' ELSE 'cleared' END);
END $$;
