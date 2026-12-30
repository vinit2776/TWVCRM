-- Migration 00843: petty cash box — how much cash Accounts holds, and requests for more.
-- Accounts request a top-up, an admin approves it, Accounts pay it from Acc Payables; only then
-- does the box go up. Every cash movement on a slip is written by triggers, so no code path that
-- hands over, takes back or repays cash can skip the box. Hidden with petty_cash_slips_enabled.
-- Rollback: DROP the three triggers, pc_box_* functions, petty_cash_box_ledger, petty_cash_box_requests
--   and the sequence.

CREATE SEQUENCE IF NOT EXISTS petty_cash_box_request_seq;

CREATE TABLE IF NOT EXISTS petty_cash_box_requests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number VARCHAR(30) NOT NULL UNIQUE DEFAULT
    ('PCB-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' ||
     lpad(nextval('petty_cash_box_request_seq')::text, 4, '0')),
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason         TEXT NOT NULL,
  status         VARCHAR(20) NOT NULL DEFAULT 'waiting'
                   CHECK (status IN ('waiting','approved','paid','rejected','cancelled')),
  requested_by   UUID NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by     UUID REFERENCES users(id),
  decided_at     TIMESTAMPTZ,
  decision_note  TEXT,
  paid_by        UUID REFERENCES users(id),
  paid_at        TIMESTAMPTZ,
  method         VARCHAR(20) CHECK (method IN ('cash_withdrawal','cheque','cash')),
  reference      TEXT
);
-- One request in progress at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_box_one_open ON petty_cash_box_requests ((true))
  WHERE status IN ('waiting','approved');

CREATE TABLE IF NOT EXISTS petty_cash_box_ledger (
  seq           BIGSERIAL PRIMARY KEY,
  kind          VARCHAR(10) NOT NULL CHECK (kind IN ('opening','topup','slip','return','payback')),
  amount        NUMERIC(12,2) NOT NULL,
  balance_after NUMERIC(12,2) NOT NULL,
  description   TEXT NOT NULL,
  slip_id       UUID REFERENCES petty_cash_slips(id),
  request_id    UUID REFERENCES petty_cash_box_requests(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE petty_cash_box_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE petty_cash_box_ledger ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Accounts and admin read petty_cash_box_requests" ON petty_cash_box_requests;
CREATE POLICY "Accounts and admin read petty_cash_box_requests" ON petty_cash_box_requests FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users u WHERE u.auth_id = auth.uid() AND u.role IN ('admin','accounts')));
DROP POLICY IF EXISTS "Accounts and admin read petty_cash_box_ledger" ON petty_cash_box_ledger;
CREATE POLICY "Accounts and admin read petty_cash_box_ledger" ON petty_cash_box_ledger FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users u WHERE u.auth_id = auth.uid() AND u.role IN ('admin','accounts')));
GRANT SELECT ON petty_cash_box_requests, petty_cash_box_ledger TO authenticated;
GRANT ALL ON petty_cash_box_requests, petty_cash_box_ledger TO service_role;
GRANT USAGE ON SEQUENCE petty_cash_box_request_seq, petty_cash_box_ledger_seq_seq TO service_role;

-- The one way the box changes. A lock makes the running balance safe.
CREATE OR REPLACE FUNCTION pc_box_add(
  p_kind TEXT, p_amount NUMERIC, p_description TEXT, p_slip_id UUID, p_request_id UUID
) RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_balance NUMERIC(12,2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_box'));
  SELECT balance_after INTO v_balance FROM petty_cash_box_ledger ORDER BY seq DESC LIMIT 1;
  v_balance := COALESCE(v_balance, 0) + p_amount;
  INSERT INTO petty_cash_box_ledger (kind, amount, balance_after, description, slip_id, request_id)
  VALUES (p_kind, p_amount, v_balance, p_description, p_slip_id, p_request_id);
  RETURN v_balance;
END $$;

-- Cash handed out on a slip, and cash paid back to someone.
CREATE OR REPLACE FUNCTION pc_box_on_slip() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.method = 'cash' AND NEW.amount > 0 AND NEW.given_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.given_at IS NULL) THEN
    PERFORM pc_box_add('slip', -NEW.amount, NEW.slip_number || ' given to ' || NEW.person_name, NEW.id, NULL);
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
DROP TRIGGER IF EXISTS pc_box_slip ON petty_cash_slips;
CREATE TRIGGER pc_box_slip AFTER INSERT OR UPDATE OF given_at, paid_back_at ON petty_cash_slips
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_slip();

-- Unspent cash handed back counts once Accounts accept it.
CREATE OR REPLACE FUNCTION pc_box_on_return() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v petty_cash_slips%ROWTYPE;
BEGIN
  IF NEW.kind = 'return' AND NEW.return_via = 'cash' AND NEW.status = 'accepted' AND OLD.status <> 'accepted' THEN
    SELECT * INTO v FROM petty_cash_slips WHERE id = NEW.slip_id;
    PERFORM pc_box_add('return', NEW.amount, v.slip_number || ' cash returned by ' || v.person_name, v.id, NULL);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS pc_box_return ON petty_cash_slip_lines;
CREATE TRIGGER pc_box_return AFTER UPDATE OF status ON petty_cash_slip_lines
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_return();

-- Accounts pay an approved request from Acc Payables; the box goes up in the same transaction.
CREATE OR REPLACE FUNCTION pc_box_pay(p_request_id UUID, p_user UUID, p_method TEXT, p_reference TEXT)
RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r petty_cash_box_requests%ROWTYPE;
BEGIN
  SELECT * INTO r FROM petty_cash_box_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'approved' THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  IF btrim(COALESCE(p_reference,'')) = '' THEN RAISE EXCEPTION 'REFERENCE_REQUIRED'; END IF;
  UPDATE petty_cash_box_requests SET status = 'paid', paid_by = p_user, paid_at = NOW(),
    method = p_method, reference = btrim(p_reference) WHERE id = p_request_id;
  RETURN pc_box_add('topup', r.amount, r.request_number || ' paid from Acc Payables, ref ' || btrim(p_reference), NULL, r.id);
END $$;

REVOKE ALL ON FUNCTION pc_box_add(TEXT,NUMERIC,TEXT,UUID,UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_box_pay(UUID,UUID,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_box_add(TEXT,NUMERIC,TEXT,UUID,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_box_pay(UUID,UUID,TEXT,TEXT) TO service_role;

-- Cash in hand with Accounts on 2026-12-30, given by the business.
INSERT INTO petty_cash_box_ledger (kind, amount, balance_after, description)
SELECT 'opening', 1089, 1089, 'Opening cash in box'
WHERE NOT EXISTS (SELECT 1 FROM petty_cash_box_ledger);
