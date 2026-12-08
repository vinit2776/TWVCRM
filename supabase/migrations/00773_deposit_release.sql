-- Releasing a security deposit at contract exit.
--
-- The exit settlement is where a deposit is freed. What is releasable is the
-- customer's pool (00502) less what their other contracts still require, and
-- the person sending the settlement splits it, after charges, between:
-- keep it for this customer, refund it, or move it to another customer.
-- Nothing moves until an admin approves. A move to another customer needs an
-- admin other than the sender.
--
-- Rollback: re-run get_deposit_available_balance and request_deposit_adjustment
-- from 00502_pooled_customer_deposits.sql and approve_exit_settlement from
-- 00616_exit_settlements.sql, then
--   DROP TRIGGER exit_settlement_release_transfer ON exit_settlements;
--   DROP TRIGGER exit_settlement_return_transfer ON exit_settlements;
--   DROP FUNCTION exit_settlement_create_transfer();
--   DROP FUNCTION exit_settlement_reject_transfer();
--   DROP TABLE deposit_transfers;
--   DROP FUNCTION deposit_transfer_net(UUID);
--   DROP FUNCTION deposit_transfer_reserved(UUID);
--   ALTER TABLE exit_settlements DROP COLUMN transfer_amount, DROP COLUMN transfer_lead_id,
--     DROP COLUMN transfer_reason, DROP COLUMN transfer_proof_url, DROP COLUMN kept_amount,
--     DROP COLUMN pool_only_amount;

CREATE TABLE IF NOT EXISTS deposit_transfers (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_lead_id      UUID NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  to_lead_id        UUID NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  amount            NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason            TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  proof_path        TEXT,
  status            TEXT NOT NULL DEFAULT 'pending_approval'
                      CHECK (status IN ('pending_approval', 'approved', 'rejected')),
  requested_by      UUID NOT NULL REFERENCES users(id),
  requested_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by       UUID REFERENCES users(id),
  approved_at       TIMESTAMPTZ,
  rejected_by       UUID REFERENCES users(id),
  rejected_at       TIMESTAMPTZ,
  rejection_reason  TEXT,
  exit_settlement_id UUID NOT NULL REFERENCES exit_settlements(id) ON DELETE RESTRICT,
  CHECK (from_lead_id <> to_lead_id)
);

ALTER TABLE exit_settlements
  ADD COLUMN IF NOT EXISTS transfer_amount    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (transfer_amount >= 0),
  ADD COLUMN IF NOT EXISTS transfer_lead_id   UUID REFERENCES leads(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS transfer_reason    TEXT,
  ADD COLUMN IF NOT EXISTS transfer_proof_url TEXT,
  ADD COLUMN IF NOT EXISTS kept_amount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (kept_amount >= 0),
  -- Part of a refund or retention that no contract row holds (it came from a
  -- top-up or a transfer), so the pool has to subtract it from here.
  ADD COLUMN IF NOT EXISTS pool_only_amount   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (pool_only_amount >= 0);

CREATE INDEX IF NOT EXISTS idx_deposit_transfers_from ON deposit_transfers (from_lead_id, status);
CREATE INDEX IF NOT EXISTS idx_deposit_transfers_to ON deposit_transfers (to_lead_id, status);

ALTER TABLE deposit_transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "deposit_transfers_select" ON deposit_transfers FOR SELECT TO authenticated USING (true);
GRANT SELECT ON deposit_transfers TO authenticated;
GRANT ALL ON deposit_transfers TO service_role;

-- Approved money in, less approved money out.
CREATE OR REPLACE FUNCTION deposit_transfer_net(p_lead_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(CASE WHEN to_lead_id = p_lead_id THEN amount ELSE -amount END), 0)
  FROM deposit_transfers
  WHERE status = 'approved' AND (from_lead_id = p_lead_id OR to_lead_id = p_lead_id);
$$;

-- Money promised out but not yet approved.
CREATE OR REPLACE FUNCTION deposit_transfer_reserved(p_lead_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(amount), 0)
  FROM deposit_transfers
  WHERE status = 'pending_approval' AND from_lead_id = p_lead_id;
$$;

-- As 00502, plus transfers: approved ones move the collected figure, pending
-- outgoing ones count as committed.
CREATE OR REPLACE FUNCTION get_deposit_available_balance(p_contract_id UUID)
RETURNS TABLE(
  source_contract_id UUID,
  source_proposal_id UUID,
  source_lead_id UUID,
  deposit_collected NUMERIC,
  committed NUMERIC,
  available NUMERIC,
  -- NULL when available > 0. Otherwise one of:
  --   no_proposal      — no contract belonging to this customer has ever had a proposal
  --   deposit_pending  — some contract of this customer has a deposit amount on file, unpaid
  --   no_deposit       — nothing was ever collected across any of this customer's contracts
  --   fully_committed  — collected, but already spoken for
  unavailable_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source_contract UUID;
  v_source_proposal_id UUID;
  v_lead_id UUID;
  v_collected NUMERIC;
  v_committed NUMERIC;
  v_available NUMERIC;
  v_has_any_proposal BOOLEAN;
  v_has_pending_deposit BOOLEAN;
BEGIN
  v_source_contract := resolve_deposit_source_contract(p_contract_id);
  SELECT proposal_id INTO v_source_proposal_id FROM contracts WHERE id = v_source_contract;

  SELECT lead_id INTO v_lead_id FROM contracts WHERE id = p_contract_id;

  SELECT COALESCE(SUM(
    GREATEST(
      (CASE WHEN c.deposit_payment_status = 'paid'
         THEN COALESCE(c.deposit_payment_amount, c.security_deposit_amount, 0)
         ELSE 0 END)
      - COALESCE(c.deposit_refunded_amount, 0),
      0
    )
  ), 0)
  INTO v_collected
  FROM contracts c WHERE c.lead_id = v_lead_id;

  v_collected := v_collected + COALESCE((
    SELECT SUM(dt.amount) FROM deposit_topups dt
    WHERE dt.source_lead_id = v_lead_id AND dt.status = 'paid'
  ), 0) + deposit_transfer_net(v_lead_id) - COALESCE((
    SELECT SUM(es.pool_only_amount) FROM exit_settlements es
    WHERE es.lead_id = v_lead_id AND es.status IN ('approved', 'paid', 'closed')
  ), 0);

  SELECT COALESCE(SUM(da.amount), 0) INTO v_committed
  FROM deposit_adjustments da
  WHERE da.source_lead_id = v_lead_id
    AND da.status IN ('pending_approval', 'approved');

  v_committed := v_committed + deposit_transfer_reserved(v_lead_id);

  v_available := GREATEST(v_collected - v_committed, 0);

  SELECT EXISTS(SELECT 1 FROM contracts WHERE lead_id = v_lead_id AND proposal_id IS NOT NULL)
    INTO v_has_any_proposal;
  SELECT EXISTS(
    SELECT 1 FROM contracts
    WHERE lead_id = v_lead_id
      AND deposit_payment_status IS DISTINCT FROM 'paid'
      AND COALESCE(security_deposit_amount, 0) > 0
  ) INTO v_has_pending_deposit;

  RETURN QUERY SELECT v_source_contract, v_source_proposal_id, v_lead_id, v_collected, v_committed, v_available,
    CASE
      WHEN v_available > 0 THEN NULL
      WHEN v_collected > 0 THEN 'fully_committed'
      WHEN NOT v_has_any_proposal THEN 'no_proposal'
      WHEN v_has_pending_deposit THEN 'deposit_pending'
      ELSE 'no_deposit'
    END::TEXT;
END;
$$;

-- As 00502, but the balance check now reads the one pool function so transfers
-- are counted here too.
CREATE OR REPLACE FUNCTION request_deposit_adjustment(
  p_contract_id UUID,
  p_billing_statement_id UUID,
  p_amount NUMERIC,
  p_requested_by UUID,
  p_notify_customer BOOLEAN DEFAULT FALSE
)
RETURNS TABLE(success BOOLEAN, error TEXT, adjustment_id UUID, available_after NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pool RECORD;
  v_lead_id UUID;
  v_statement_status TEXT;
  v_statement_contract UUID;
  v_new_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN QUERY SELECT FALSE, 'Amount must be greater than zero', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  SELECT bs.status, bs.contract_id INTO v_statement_status, v_statement_contract
  FROM billing_statements bs WHERE bs.id = p_billing_statement_id;

  IF v_statement_status IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Billing statement not found', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  IF v_statement_contract IS DISTINCT FROM p_contract_id THEN
    RETURN QUERY SELECT FALSE, 'Billing statement does not belong to this contract', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  IF v_statement_status NOT IN ('finalized', 'exported') THEN
    RETURN QUERY SELECT FALSE,
      'Statement must be finalized or exported before recording a deposit adjustment',
      NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  SELECT lead_id INTO v_lead_id FROM contracts WHERE id = p_contract_id;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || v_lead_id::text));

  SELECT * INTO v_pool FROM get_deposit_available_balance(p_contract_id);

  IF v_pool.deposit_collected <= 0 THEN
    RETURN QUERY SELECT FALSE, 'No paid deposit found for this contract', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  IF p_amount > v_pool.available + 0.01 THEN
    RETURN QUERY SELECT FALSE,
      format('Amount exceeds available deposit balance (available: %s)', ROUND(v_pool.available, 2)),
      NULL::UUID, v_pool.available;
    RETURN;
  END IF;

  INSERT INTO deposit_adjustments (
    contract_id, source_contract_id, source_proposal_id, source_lead_id, billing_statement_id, amount,
    status, requested_by, notify_customer
  ) VALUES (
    p_contract_id, v_pool.source_contract_id, v_pool.source_proposal_id, v_lead_id, p_billing_statement_id, p_amount,
    'pending_approval', p_requested_by, COALESCE(p_notify_customer, FALSE)
  ) RETURNING id INTO v_new_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_new_id, (v_pool.available - p_amount);
END;
$$;

-- A settlement that moves money raises its transfer in the same transaction,
-- which reserves the amount until the admin decides.
CREATE OR REPLACE FUNCTION exit_settlement_create_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_available NUMERIC;
BEGIN
  IF NEW.transfer_lead_id IS NULL OR NEW.transfer_lead_id = NEW.lead_id THEN
    RAISE EXCEPTION 'Choose a different customer to receive the deposit';
  END IF;
  IF length(btrim(COALESCE(NEW.transfer_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'A reason is required to move a deposit to another customer';
  END IF;
  -- The pool is read through a contract, so the receiver needs one.
  IF NOT EXISTS (SELECT 1 FROM contracts WHERE lead_id = NEW.transfer_lead_id) THEN
    RAISE EXCEPTION 'The receiving customer has no contract yet. Create its contract first.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || NEW.lead_id::text));
  SELECT b.available INTO v_available FROM get_deposit_available_balance(NEW.contract_id) b;
  IF NEW.transfer_amount > COALESCE(v_available, 0) + 0.01 THEN
    RAISE EXCEPTION 'Amount exceeds the available deposit (available: %)', ROUND(COALESCE(v_available, 0), 2);
  END IF;

  INSERT INTO deposit_transfers (from_lead_id, to_lead_id, amount, reason, proof_path, requested_by, exit_settlement_id)
  VALUES (NEW.lead_id, NEW.transfer_lead_id, NEW.transfer_amount, btrim(NEW.transfer_reason), NEW.transfer_proof_url, NEW.cleared_by, NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER exit_settlement_release_transfer
  AFTER INSERT ON exit_settlements
  FOR EACH ROW WHEN (NEW.transfer_amount > 0)
  EXECUTE FUNCTION exit_settlement_create_transfer();

CREATE OR REPLACE FUNCTION exit_settlement_reject_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE deposit_transfers
  SET status = 'rejected', rejected_by = NEW.returned_by, rejected_at = NOW(), rejection_reason = NEW.return_reason
  WHERE exit_settlement_id = NEW.id AND status = 'pending_approval';
  RETURN NEW;
END;
$$;

CREATE TRIGGER exit_settlement_return_transfer
  AFTER UPDATE OF status ON exit_settlements
  FOR EACH ROW WHEN (NEW.status = 'returned')
  EXECUTE FUNCTION exit_settlement_reject_transfer();

-- Replaces 00616. The old version allowed only money recorded on the exiting
-- contract itself, so a renewal, top-up or pooled deposit could never be
-- released. The limit is now the pool less what other contracts require.
CREATE OR REPLACE FUNCTION approve_exit_settlement(
  p_settlement_id UUID,
  p_approved_by   UUID
)
RETURNS TABLE(success BOOLEAN, error TEXT, new_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_s          exit_settlements%ROWTYPE;
  v_role       TEXT;
  v_need       NUMERIC;
  v_left       NUMERIC;
  v_take       NUMERIC;
  v_pool       NUMERIC;
  v_others     NUMERIC;
  v_releasable NUMERIC;
  v_status     TEXT;
  c            RECORD;
BEGIN
  SELECT * INTO v_s FROM exit_settlements WHERE id = p_settlement_id FOR UPDATE;
  IF v_s.id IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Settlement not found', NULL::TEXT; RETURN;
  END IF;
  IF v_s.status <> 'pending_approval' THEN
    RETURN QUERY SELECT FALSE, format('Settlement is not awaiting approval (status: %s)', v_s.status), NULL::TEXT; RETURN;
  END IF;

  SELECT role INTO v_role FROM users WHERE id = p_approved_by;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RETURN QUERY SELECT FALSE, 'Only an admin can approve an exit settlement', NULL::TEXT; RETURN;
  END IF;
  IF v_s.transfer_amount > 0 AND v_s.cleared_by = p_approved_by THEN
    RETURN QUERY SELECT FALSE, 'This moves money to another customer, so an admin other than the sender has to approve it', NULL::TEXT; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || v_s.lead_id::text));

  v_need := v_s.refund_amount + v_s.retained_amount;

  SELECT available INTO v_pool FROM get_deposit_available_balance(v_s.contract_id);
  -- This settlement's own pending transfer is already held back from the pool.
  v_pool := COALESCE(v_pool, 0) + COALESCE((
    SELECT SUM(amount) FROM deposit_transfers
    WHERE exit_settlement_id = v_s.id AND status = 'pending_approval'
  ), 0);

  -- Same rule as src/lib/deposit-requirement.ts for activated contracts.
  SELECT COALESCE(SUM(
    CASE WHEN COALESCE(o.security_deposit_amount, 0) > 0 THEN o.security_deposit_amount
         ELSE ROUND(COALESCE(o.security_deposit_months, 0) * COALESCE(o.subtotal, o.total_amount, 0), 2)
    END
  ), 0)
  INTO v_others
  FROM contracts o
  WHERE o.lead_id = v_s.lead_id AND o.id <> v_s.contract_id
    AND o.status IN ('active', 'renewal_in_progress', 'expired');

  v_releasable := GREATEST(v_pool - v_others, 0);
  IF v_need + v_s.transfer_amount > v_releasable + 0.01 THEN
    RETURN QUERY SELECT FALSE,
      format('The releasable deposit has changed since this was sent (releasable %s, needs %s). Return it for changes.', ROUND(v_releasable, 2), ROUND(v_need + v_s.transfer_amount, 2)),
      NULL::TEXT;
    RETURN;
  END IF;

  -- Book the money leaving on the rows that hold it: this contract first, then
  -- the customer's finished ones. Contracts still running are left untouched.
  v_left := v_need;
  FOR c IN
    SELECT k.id,
           GREATEST(COALESCE(k.deposit_payment_amount, k.security_deposit_amount, 0) - COALESCE(k.deposit_refunded_amount, 0), 0) AS held
    FROM contracts k
    WHERE k.lead_id = v_s.lead_id AND k.deposit_payment_status = 'paid'
      AND (k.id = v_s.contract_id OR k.status NOT IN ('active', 'renewal_in_progress', 'expired'))
    ORDER BY (k.id = v_s.contract_id) DESC, k.created_at DESC
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(c.held, v_left);
    CONTINUE WHEN v_take <= 0;
    UPDATE contracts SET
      deposit_refunded_amount  = COALESCE(deposit_refunded_amount, 0) + v_take,
      deposit_refunded_at      = NOW(),
      deposit_refund_reference = 'EXIT-' || substr(v_s.id::text, 1, 8)
    WHERE id = c.id;
    v_left := v_left - v_take;
  END LOOP;

  UPDATE deposit_transfers
  SET status = 'approved', approved_by = p_approved_by, approved_at = NOW()
  WHERE exit_settlement_id = v_s.id AND status = 'pending_approval';

  v_status := CASE WHEN v_s.refund_amount > 0 THEN 'approved' ELSE 'closed' END;
  UPDATE exit_settlements SET
    status = v_status, approved_by = p_approved_by, approved_at = NOW(), updated_at = NOW(),
    pool_only_amount = GREATEST(v_left, 0)
  WHERE id = p_settlement_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_status;
END;
$$;

REVOKE ALL ON FUNCTION deposit_transfer_net(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION deposit_transfer_reserved(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION approve_exit_settlement(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION deposit_transfer_net(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION deposit_transfer_reserved(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION approve_exit_settlement(UUID, UUID) TO service_role;
