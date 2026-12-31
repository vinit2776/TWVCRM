-- Migration 00853: a rejected petty cash line is a permanent record. It is no longer edited,
-- removed or resent; "Use again" copies it (with its attachments) into a new line.
-- Rollback: DROP FUNCTION pc_reuse_line(UUID,UUID); DROP INDEX uq_pc_slip_lines_reused;
-- ALTER TABLE petty_cash_slip_lines DROP COLUMN reused_from_id; restore pc_refresh_slip from 00841.

ALTER TABLE petty_cash_slip_lines
  ADD COLUMN IF NOT EXISTS reused_from_id UUID REFERENCES petty_cash_slip_lines(id);
-- One copy of a rejected line at a time, so the same bill cannot be claimed twice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_slip_lines_reused
  ON petty_cash_slip_lines(reused_from_id) WHERE reused_from_id IS NOT NULL;

-- A rejected line (status 'sent_back') no longer holds a slip open as "unsent".
CREATE OR REPLACE FUNCTION pc_refresh_slip(p_slip_id UUID) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v        petty_cash_slips%ROWTYPE;
  v_sent   INT;
  v_unsent INT;
  v_ok     NUMERIC(12,2);
  v_status TEXT;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.status NOT IN ('with_person','sent','to_repay','cleared') THEN RETURN v.status; END IF;
  SELECT count(*) FILTER (WHERE status = 'sent'),
         count(*) FILTER (WHERE status = 'draft'),
         COALESCE(sum(amount) FILTER (WHERE status = 'accepted'), 0)
    INTO v_sent, v_unsent, v_ok FROM petty_cash_slip_lines WHERE slip_id = p_slip_id;
  v_status := CASE
    WHEN v_sent > 0 THEN 'sent'
    WHEN v_unsent > 0 THEN 'with_person'
    WHEN v.kind = 'claim' AND v_ok = 0 THEN 'with_person'
    WHEN v_ok > v.amount AND v.paid_back_at IS NULL THEN 'to_repay'
    WHEN v_ok >= v.amount THEN 'cleared'
    ELSE 'with_person' END;
  UPDATE petty_cash_slips SET status = v_status,
    cleared_at = CASE WHEN v_status = 'cleared' THEN COALESCE(cleared_at, NOW()) END
  WHERE id = p_slip_id;
  RETURN v_status;
END $$;

-- Copy a rejected line into a new unsent one. If its slip is already finished, the copy goes on
-- a new claim (money the person paid themselves). Returns the slip the copy landed on.
CREATE OR REPLACE FUNCTION pc_reuse_line(p_line_id UUID, p_user UUID) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l        petty_cash_slip_lines%ROWTYPE;
  s        petty_cash_slips%ROWTYPE;
  v_target UUID;
  v_new    UUID;
  v_live   NUMERIC(12,2);
BEGIN
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  SELECT * INTO s FROM petty_cash_slips WHERE id = l.slip_id FOR UPDATE;
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id FOR UPDATE;
  IF l.status <> 'sent_back' OR s.status IN ('cancelled','rejected') THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF EXISTS (SELECT 1 FROM petty_cash_slip_lines WHERE reused_from_id = p_line_id) THEN
    RAISE EXCEPTION 'ALREADY_REUSED';
  END IF;

  IF s.status IN ('with_person','sent') THEN
    v_target := s.id;
    IF l.kind = 'return' THEN
      SELECT COALESCE(sum(amount), 0) INTO v_live FROM petty_cash_slip_lines
        WHERE slip_id = s.id AND status IN ('draft','sent','accepted');
      IF l.amount > s.amount - v_live THEN RAISE EXCEPTION 'RETURN_TOO_BIG'; END IF;
    END IF;
  ELSE
    IF l.kind = 'return' THEN RAISE EXCEPTION 'RETURN_TOO_BIG'; END IF;
    IF s.person_id IS NULL THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
    v_target := (pc_create_claim(s.person_id, s.person_name, 'Used again: ' || l.description, p_user)->>'id')::uuid;
  END IF;

  INSERT INTO petty_cash_slip_lines (slip_id, kind, amount, description, no_bill_reason, return_via,
    reference, created_by, task_spend_pr_id, reused_from_id)
  VALUES (v_target, l.kind, l.amount, l.description, l.no_bill_reason, l.return_via,
    l.reference, p_user, l.task_spend_pr_id, l.id)
  RETURNING id INTO v_new;

  INSERT INTO petty_cash_attachments (slip_line_id, kind, storage_path, file_name, mime_type, size_bytes, uploaded_by)
  SELECT v_new, kind, storage_path, file_name, mime_type, size_bytes, uploaded_by
    FROM petty_cash_attachments WHERE slip_line_id = l.id;

  PERFORM pc_refresh_slip(v_target);
  RETURN v_target;
END $$;

REVOKE ALL ON FUNCTION pc_refresh_slip(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_reuse_line(UUID,UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_refresh_slip(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_reuse_line(UUID,UUID) TO service_role;

-- Slips that were waiting only because of a rejected line move to where they now stand.
SELECT pc_refresh_slip(x.slip_id)
  FROM (SELECT DISTINCT slip_id FROM petty_cash_slip_lines WHERE status = 'sent_back') x;
