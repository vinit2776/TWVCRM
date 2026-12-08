-- Move security deposit money from one customer to another (for example when a
-- customer splits a contract between two of its companies).
--
-- Deposits are pooled per customer (00502). A transfer is a record that takes
-- money out of one customer's pool and puts it into another's; no contract,
-- top-up or receipt row is rewritten. Request by admin / manager / accounts,
-- approval by an admin who did not request it. While pending, the amount is
-- reserved on the sending customer so it cannot be spent twice. To undo an
-- approved transfer, raise one in the opposite direction.
--
-- Rollback: re-run get_deposit_available_balance and request_deposit_adjustment
-- from 00502_pooled_customer_deposits.sql, then
--   DROP FUNCTION approve_deposit_transfer(UUID, UUID);
--   DROP FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID);
--   DROP FUNCTION deposit_transfer_net(UUID);
--   DROP FUNCTION deposit_transfer_reserved(UUID);
--   DROP TABLE deposit_transfers;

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
  CHECK (from_lead_id <> to_lead_id)
);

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
  ), 0) + deposit_transfer_net(v_lead_id);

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

CREATE OR REPLACE FUNCTION request_deposit_transfer(
  p_from_lead_id UUID,
  p_to_lead_id UUID,
  p_amount NUMERIC,
  p_reason TEXT,
  p_proof_path TEXT,
  p_requested_by UUID
)
RETURNS TABLE(success BOOLEAN, error TEXT, transfer_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from_contract UUID;
  v_available NUMERIC;
  v_new_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN QUERY SELECT FALSE, 'Amount must be greater than zero'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  IF p_from_lead_id = p_to_lead_id THEN
    RETURN QUERY SELECT FALSE, 'Choose a different customer to receive the deposit'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN
    RETURN QUERY SELECT FALSE, 'A reason is required'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  -- The pool is read through a contract, so both customers need one.
  SELECT id INTO v_from_contract FROM contracts WHERE lead_id = p_from_lead_id LIMIT 1;
  IF v_from_contract IS NULL THEN
    RETURN QUERY SELECT FALSE, 'The sending customer holds no deposit'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM contracts WHERE lead_id = p_to_lead_id) THEN
    RETURN QUERY SELECT FALSE, 'The receiving customer has no contract yet. Create its contract first.'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || p_from_lead_id::text));

  SELECT b.available INTO v_available FROM get_deposit_available_balance(v_from_contract) b;
  IF p_amount > COALESCE(v_available, 0) + 0.01 THEN
    RETURN QUERY SELECT FALSE,
      format('Amount exceeds the available deposit (available: %s)', ROUND(COALESCE(v_available, 0), 2)),
      NULL::UUID;
    RETURN;
  END IF;

  INSERT INTO deposit_transfers (from_lead_id, to_lead_id, amount, reason, proof_path, requested_by)
  VALUES (p_from_lead_id, p_to_lead_id, p_amount, btrim(p_reason), p_proof_path, p_requested_by)
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_new_id;
END;
$$;

CREATE OR REPLACE FUNCTION approve_deposit_transfer(p_transfer_id UUID, p_approved_by UUID)
RETURNS TABLE(success BOOLEAN, error TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t deposit_transfers%ROWTYPE;
  v_from_contract UUID;
  v_pool RECORD;
BEGIN
  SELECT * INTO v_t FROM deposit_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'Transfer not found'::TEXT;
    RETURN;
  END IF;
  IF v_t.status <> 'pending_approval' THEN
    RETURN QUERY SELECT FALSE, 'This transfer has already been decided'::TEXT;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_approved_by AND role = 'admin') THEN
    RETURN QUERY SELECT FALSE, 'Only an admin can approve a deposit transfer'::TEXT;
    RETURN;
  END IF;
  IF v_t.requested_by = p_approved_by THEN
    RETURN QUERY SELECT FALSE, 'You requested this transfer, so another admin has to approve it'::TEXT;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || v_t.from_lead_id::text));

  -- The pending amount is already counted as committed, so the money is still
  -- there as long as collected covers committed (a refund since the request
  -- could have removed it).
  SELECT id INTO v_from_contract FROM contracts WHERE lead_id = v_t.from_lead_id LIMIT 1;
  SELECT * INTO v_pool FROM get_deposit_available_balance(v_from_contract);
  IF v_pool.deposit_collected - v_pool.committed < -0.01 THEN
    RETURN QUERY SELECT FALSE, 'The sending customer no longer holds enough deposit'::TEXT;
    RETURN;
  END IF;

  UPDATE deposit_transfers
  SET status = 'approved', approved_by = p_approved_by, approved_at = NOW()
  WHERE id = p_transfer_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION deposit_transfer_net(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION deposit_transfer_reserved(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION approve_deposit_transfer(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION deposit_transfer_net(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION deposit_transfer_reserved(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION approve_deposit_transfer(UUID, UUID) TO service_role;
