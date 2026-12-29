-- Migration 00839: petty cash "cash slips" (phase 1 of docs/plans/petty-cash-advance-revamp.md)
-- Accounts hands money to a person; each handover is one numbered slip that stays open until the
-- person has accounted for it line by line. Separate tables from petty_cash_entries on purpose: the
-- old expense flow (approvals inbox, analytics, ledger, auto-expiry) must not see slip lines.
-- Ships dark: app_settings.petty_cash_slips_enabled = 'false'.
-- Rollback: DROP the four pc_slip functions, petty_cash_slip_lines, petty_cash_slips and the sequence;
--   restore chk_pc_attachment_target from 00739 and drop petty_cash_attachments.slip_line_id.

CREATE SEQUENCE IF NOT EXISTS petty_cash_slip_seq;

CREATE TABLE IF NOT EXISTS petty_cash_slips (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slip_number    VARCHAR(30) NOT NULL UNIQUE,
  person_id      UUID REFERENCES users(id),        -- NULL for someone without a login
  person_name    TEXT NOT NULL,
  person_phone   TEXT,
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  purpose        TEXT NOT NULL,
  method         VARCHAR(20) NOT NULL CHECK (method IN ('cash','upi','bank_transfer')),
  reference      TEXT,
  status         VARCHAR(20) NOT NULL CHECK (status IN
                   ('waiting_admin','ready','with_person','sent','cleared','rejected','cancelled')),
  due_date       DATE NOT NULL,
  over_budget_by NUMERIC(12,2),
  created_by     UUID NOT NULL REFERENCES users(id),
  given_by       UUID REFERENCES users(id),
  given_at       TIMESTAMPTZ,
  decided_by     UUID REFERENCES users(id),
  decided_at     TIMESTAMPTZ,
  decision_note  TEXT,
  confirmed_at   TIMESTAMPTZ,
  reminded_at    TIMESTAMPTZ,
  reminder_count INT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pc_slips_person ON petty_cash_slips(person_id);
CREATE INDEX IF NOT EXISTS idx_pc_slips_status ON petty_cash_slips(status);
CREATE INDEX IF NOT EXISTS idx_pc_slips_given ON petty_cash_slips(given_at);
DROP TRIGGER IF EXISTS update_petty_cash_slips_updated_at ON petty_cash_slips;
CREATE TRIGGER update_petty_cash_slips_updated_at BEFORE UPDATE ON petty_cash_slips
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TABLE IF NOT EXISTS petty_cash_slip_lines (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slip_id        UUID NOT NULL REFERENCES petty_cash_slips(id),
  kind           VARCHAR(20) NOT NULL CHECK (kind IN ('bill','payment_proof','no_bill','return')),
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description    TEXT NOT NULL,
  no_bill_reason TEXT,
  return_via     VARCHAR(10) CHECK (return_via IN ('cash','transfer')),
  reference      TEXT,
  status         VARCHAR(20) NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','sent','accepted','sent_back')),
  review_note    TEXT,
  created_by     UUID NOT NULL REFERENCES users(id),
  sent_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_pc_slip_line_reason CHECK (kind <> 'no_bill' OR btrim(COALESCE(no_bill_reason,'')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_pc_slip_lines_slip ON petty_cash_slip_lines(slip_id);

ALTER TABLE petty_cash_slips ENABLE ROW LEVEL SECURITY;
ALTER TABLE petty_cash_slip_lines ENABLE ROW LEVEL SECURITY;

-- Your own slips; accounts and admin see all. Writes go through API routes (service role).
DROP POLICY IF EXISTS "Read own or all petty_cash_slips" ON petty_cash_slips;
CREATE POLICY "Read own or all petty_cash_slips" ON petty_cash_slips FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users u WHERE u.auth_id = auth.uid()
                 AND (u.role IN ('admin','accounts') OR u.id = petty_cash_slips.person_id)));
DROP POLICY IF EXISTS "Read lines of visible petty_cash_slips" ON petty_cash_slip_lines;
CREATE POLICY "Read lines of visible petty_cash_slips" ON petty_cash_slip_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM petty_cash_slips s WHERE s.id = petty_cash_slip_lines.slip_id));
GRANT SELECT ON petty_cash_slips, petty_cash_slip_lines TO authenticated;
GRANT ALL ON petty_cash_slips, petty_cash_slip_lines TO service_role;

-- Bills and proofs on a slip line reuse the existing attachments table.
ALTER TABLE petty_cash_attachments ADD COLUMN IF NOT EXISTS slip_line_id UUID
  REFERENCES petty_cash_slip_lines(id) ON DELETE CASCADE;
ALTER TABLE petty_cash_attachments DROP CONSTRAINT IF EXISTS chk_pc_attachment_target;
ALTER TABLE petty_cash_attachments ADD CONSTRAINT chk_pc_attachment_target
  CHECK (num_nonnulls(entry_id, request_id, slip_line_id) = 1);
CREATE INDEX IF NOT EXISTS idx_pc_attachments_slip_line ON petty_cash_attachments(slip_line_id);

INSERT INTO app_settings (key, value) VALUES
  ('petty_cash_slips_enabled', 'false'),
  ('petty_cash_monthly_budget', '0'),
  ('petty_cash_due_days', '7')
ON CONFLICT (key) DO NOTHING;

-- Money given this calendar month (IST). Accepted returns reduce it (phase 2 accepts lines).
CREATE OR REPLACE FUNCTION pc_slip_month_used() RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (SELECT date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' AS start)
  SELECT COALESCE((SELECT SUM(s.amount) FROM petty_cash_slips s, m
                    WHERE s.given_at >= m.start AND s.status IN ('with_person','sent','cleared')), 0)
       - COALESCE((SELECT SUM(l.amount) FROM petty_cash_slip_lines l, m
                    WHERE l.kind = 'return' AND l.status = 'accepted' AND l.sent_at >= m.start), 0);
$$;

-- Create a slip. One lock across all callers so two handovers cannot both fit under the limit.
CREATE OR REPLACE FUNCTION pc_create_slip(
  p_person_id UUID, p_person_name TEXT, p_person_phone TEXT, p_amount NUMERIC, p_purpose TEXT,
  p_method TEXT, p_reference TEXT, p_due_date DATE, p_created_by UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_budget NUMERIC(12,2);
  v_over   NUMERIC(12,2);
  v_id     UUID;
  v_number TEXT;
BEGIN
  IF p_person_id IS NOT NULL AND p_person_id = p_created_by THEN RAISE EXCEPTION 'SELF_GIVE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_slip_budget'));
  SELECT COALESCE(NULLIF(value,'')::numeric, 0) INTO v_budget FROM app_settings WHERE key = 'petty_cash_monthly_budget';
  v_over := p_amount - (COALESCE(v_budget, 0) - pc_slip_month_used());
  IF v_over <= 0 AND p_method <> 'cash' AND btrim(COALESCE(p_reference,'')) = '' THEN
    RAISE EXCEPTION 'REFERENCE_REQUIRED';
  END IF;
  v_number := 'PCS-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' ||
              lpad(nextval('petty_cash_slip_seq')::text, 4, '0');
  INSERT INTO petty_cash_slips (slip_number, person_id, person_name, person_phone, amount, purpose, method,
    reference, status, due_date, over_budget_by, created_by, given_by, given_at)
  VALUES (v_number, p_person_id, p_person_name, p_person_phone, p_amount, p_purpose, p_method,
    CASE WHEN v_over > 0 THEN NULL ELSE NULLIF(btrim(COALESCE(p_reference,'')),'') END,
    CASE WHEN v_over > 0 THEN 'waiting_admin' ELSE 'with_person' END,
    p_due_date, CASE WHEN v_over > 0 THEN v_over END, p_created_by,
    CASE WHEN v_over > 0 THEN NULL ELSE p_created_by END,
    CASE WHEN v_over > 0 THEN NULL ELSE NOW() END)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'slip_number', v_number,
    'status', CASE WHEN v_over > 0 THEN 'waiting_admin' ELSE 'with_person' END);
END $$;

-- Admin decision on an over-budget slip. Never your own request or your own money.
CREATE OR REPLACE FUNCTION pc_decide_slip(p_slip_id UUID, p_admin_id UUID, p_approve BOOLEAN, p_note TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.status <> 'waiting_admin' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF p_admin_id = v.created_by OR p_admin_id = v.person_id THEN RAISE EXCEPTION 'SELF_DECIDE'; END IF;
  UPDATE petty_cash_slips SET status = CASE WHEN p_approve THEN 'ready' ELSE 'rejected' END,
    decided_by = p_admin_id, decided_at = NOW(), decision_note = p_note WHERE id = p_slip_id;
END $$;

-- Hand over an admin-approved slip. The person counts as holding the money from this moment.
CREATE OR REPLACE FUNCTION pc_hand_slip(p_slip_id UUID, p_user UUID, p_reference TEXT, p_due_date DATE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  SELECT * INTO v FROM petty_cash_slips WHERE id = p_slip_id FOR UPDATE;
  IF NOT FOUND OR v.status <> 'ready' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF p_user = v.person_id THEN RAISE EXCEPTION 'SELF_GIVE'; END IF;
  IF v.method <> 'cash' AND btrim(COALESCE(p_reference,'')) = '' THEN RAISE EXCEPTION 'REFERENCE_REQUIRED'; END IF;
  UPDATE petty_cash_slips SET status = 'with_person', given_by = p_user, given_at = NOW(),
    reference = NULLIF(btrim(COALESCE(p_reference,'')),''), due_date = p_due_date WHERE id = p_slip_id;
END $$;

REVOKE ALL ON FUNCTION pc_slip_month_used() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_create_slip(UUID,TEXT,TEXT,NUMERIC,TEXT,TEXT,TEXT,DATE,UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_decide_slip(UUID,UUID,BOOLEAN,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_hand_slip(UUID,UUID,TEXT,DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_slip_month_used() TO service_role;
GRANT EXECUTE ON FUNCTION pc_create_slip(UUID,TEXT,TEXT,NUMERIC,TEXT,TEXT,TEXT,DATE,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_decide_slip(UUID,UUID,BOOLEAN,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION pc_hand_slip(UUID,UUID,TEXT,DATE) TO service_role;
