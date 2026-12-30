-- Migration 00841: petty cash slips phase 2 — Accounts checks lines, accounting heads,
-- pay-backs (including "I paid with my own money" claims) and Tally posting.
-- Builds on 00839. Rollback: drop the pc_* functions below and petty_cash_heads, drop the added
-- columns, restore the status/amount checks and pc_slip_month_used() from 00839.

CREATE TABLE IF NOT EXISTS petty_cash_heads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              VARCHAR(100) NOT NULL,
  tally_ledger_name VARCHAR(200),
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_by        UUID REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_heads_name ON petty_cash_heads (lower(btrim(name)));
ALTER TABLE petty_cash_heads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated users can read petty_cash_heads" ON petty_cash_heads;
CREATE POLICY "Authenticated users can read petty_cash_heads" ON petty_cash_heads FOR SELECT TO authenticated USING (true);
GRANT SELECT ON petty_cash_heads TO authenticated;
GRANT ALL ON petty_cash_heads TO service_role;

INSERT INTO petty_cash_heads (name)
SELECT v FROM unnest(ARRAY['Pantry & refreshments','Local conveyance','Labour charges','Repairs & maintenance',
  'Courier & postage','Cleaning supplies','Printing & stationery','Miscellaneous']) v
WHERE NOT EXISTS (SELECT 1 FROM petty_cash_heads);

ALTER TABLE petty_cash_slip_lines
  ADD COLUMN IF NOT EXISTS head_id     UUID REFERENCES petty_cash_heads(id),
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voucher_no  VARCHAR(60),
  ADD COLUMN IF NOT EXISTS posted_by   UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS posted_at   TIMESTAMPTZ;

ALTER TABLE petty_cash_slips
  ADD COLUMN IF NOT EXISTS kind              VARCHAR(10) NOT NULL DEFAULT 'cash' CHECK (kind IN ('cash','claim')),
  ADD COLUMN IF NOT EXISTS cleared_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payback_amount    NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS payback_method    VARCHAR(20) CHECK (payback_method IN ('cash','upi','bank_transfer')),
  ADD COLUMN IF NOT EXISTS payback_reference TEXT,
  ADD COLUMN IF NOT EXISTS paid_back_by      UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS paid_back_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payback_approval  VARCHAR(10) NOT NULL DEFAULT 'none'
    CHECK (payback_approval IN ('none','waiting','approved')),
  ADD COLUMN IF NOT EXISTS payback_note      TEXT;

-- A claim has nothing given, and an overspent slip waits as "to_repay".
ALTER TABLE petty_cash_slips DROP CONSTRAINT IF EXISTS petty_cash_slips_amount_check;
ALTER TABLE petty_cash_slips ADD CONSTRAINT petty_cash_slips_amount_check
  CHECK (amount > 0 OR (kind = 'claim' AND amount = 0));
ALTER TABLE petty_cash_slips DROP CONSTRAINT IF EXISTS petty_cash_slips_status_check;
ALTER TABLE petty_cash_slips ADD CONSTRAINT petty_cash_slips_status_check CHECK (status IN
  ('waiting_admin','ready','with_person','sent','to_repay','cleared','rejected','cancelled'));

-- Money out this month: given + paid back - returned.
CREATE OR REPLACE FUNCTION pc_slip_month_used() RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (SELECT date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' AS start)
  SELECT COALESCE((SELECT SUM(s.amount) FROM petty_cash_slips s, m
                    WHERE s.given_at >= m.start AND s.status IN ('with_person','sent','to_repay','cleared')), 0)
       + COALESCE((SELECT SUM(s.payback_amount) FROM petty_cash_slips s, m WHERE s.paid_back_at >= m.start), 0)
       - COALESCE((SELECT SUM(l.amount) FROM petty_cash_slip_lines l, m
                    WHERE l.kind = 'return' AND l.status = 'accepted' AND l.sent_at >= m.start), 0);
$$;

-- Where a slip stands, worked out from its lines. It clears only when nothing is left unsent,
-- unchecked or unpaid.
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
         count(*) FILTER (WHERE status IN ('draft','sent_back')),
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

-- Accounts accepts a line (with its head) or sends it back. Nobody checks their own spending.
CREATE OR REPLACE FUNCTION pc_review_line(
  p_line_id UUID, p_user UUID, p_accept BOOLEAN, p_head_id UUID, p_note TEXT
) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l petty_cash_slip_lines%ROWTYPE;
  s petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  SELECT * INTO s FROM petty_cash_slips WHERE id = l.slip_id FOR UPDATE;
  SELECT * INTO l FROM petty_cash_slip_lines WHERE id = p_line_id FOR UPDATE;
  IF l.status <> 'sent' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF s.person_id = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  IF p_accept AND l.kind <> 'return' AND p_head_id IS NULL THEN RAISE EXCEPTION 'HEAD_REQUIRED'; END IF;
  IF NOT p_accept AND btrim(COALESCE(p_note,'')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  UPDATE petty_cash_slip_lines SET
    status = CASE WHEN p_accept THEN 'accepted' ELSE 'sent_back' END,
    head_id = CASE WHEN p_accept AND l.kind <> 'return' THEN p_head_id END,
    review_note = CASE WHEN p_accept THEN NULL ELSE p_note END,
    reviewed_by = p_user, reviewed_at = NOW()
  WHERE id = p_line_id;
  RETURN pc_refresh_slip(l.slip_id);
END $$;

-- A claim for money someone paid themselves: a slip with nothing given.
CREATE OR REPLACE FUNCTION pc_create_claim(
  p_person_id UUID, p_person_name TEXT, p_purpose TEXT, p_created_by UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID; v_number TEXT;
BEGIN
  v_number := 'PCS-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' ||
              lpad(nextval('petty_cash_slip_seq')::text, 4, '0');
  INSERT INTO petty_cash_slips (slip_number, person_id, person_name, amount, purpose, method, status,
    due_date, created_by, kind, confirmed_at)
  VALUES (v_number, p_person_id, p_person_name, 0, p_purpose, 'cash', 'with_person',
    (NOW() AT TIME ZONE 'Asia/Kolkata')::date, p_created_by, 'claim', NOW())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'slip_number', v_number);
END $$;

-- Pay back what we owe. Past the monthly limit it needs an admin's approval first.
CREATE OR REPLACE FUNCTION pc_pay_back(p_slip_id UUID, p_user UUID, p_method TEXT, p_reference TEXT)
RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s petty_cash_slips%ROWTYPE; v_owed NUMERIC(12,2); v_budget NUMERIC(12,2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_slip_budget'));
  SELECT * INTO s FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR s.status <> 'to_repay' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF s.person_id = p_user THEN RAISE EXCEPTION 'SELF_GIVE'; END IF;
  IF p_method <> 'cash' AND btrim(COALESCE(p_reference,'')) = '' THEN RAISE EXCEPTION 'REFERENCE_REQUIRED'; END IF;
  SELECT COALESCE(sum(amount),0) - s.amount INTO v_owed
    FROM petty_cash_slip_lines WHERE slip_id = p_slip_id AND status = 'accepted';
  SELECT COALESCE(NULLIF(value,'')::numeric, 0) INTO v_budget FROM app_settings WHERE key = 'petty_cash_monthly_budget';
  IF s.payback_approval <> 'approved' AND v_owed > COALESCE(v_budget,0) - pc_slip_month_used() THEN
    RAISE EXCEPTION 'NEEDS_APPROVAL';
  END IF;
  UPDATE petty_cash_slips SET payback_amount = v_owed, payback_method = p_method,
    payback_reference = NULLIF(btrim(COALESCE(p_reference,'')),''), paid_back_by = p_user,
    paid_back_at = NOW(), payback_approval = CASE WHEN payback_approval = 'waiting' THEN 'none' ELSE payback_approval END
  WHERE id = p_slip_id;
  PERFORM pc_refresh_slip(p_slip_id);
  RETURN v_owed;
END $$;

REVOKE ALL ON FUNCTION pc_slip_month_used() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_refresh_slip(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_review_line(UUID,UUID,BOOLEAN,UUID,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_create_claim(UUID,TEXT,TEXT,UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_pay_back(UUID,UUID,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_slip_month_used() TO service_role;
GRANT EXECUTE ON FUNCTION pc_refresh_slip(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_review_line(UUID,UUID,BOOLEAN,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION pc_create_claim(UUID,TEXT,TEXT,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_pay_back(UUID,UUID,TEXT,TEXT) TO service_role;
