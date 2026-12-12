-- Release first, map later.
--
-- 1. A deposit that is free (released from a finished contract, or never
--    needed) can be mapped to a new contract for an amount the user chooses,
--    up to what the pool allows. Before, apply_pooled_deposit_to_contract
--    always took the maximum.
-- 2. A free deposit can be moved to another customer without an exit
--    settlement: a request, then a different admin approves. Reuses
--    deposit_transfers (00773); the pool already counts approved and pending
--    rows there.
--
-- Rollback:
--   DROP FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID);
--   DROP FUNCTION approve_deposit_transfer(UUID, UUID);
--   DROP FUNCTION reject_deposit_transfer(UUID, UUID, TEXT);
--   DROP FUNCTION deposit_unallocated(UUID);
--   DROP FUNCTION apply_pooled_deposit_to_contract(UUID, UUID, NUMERIC);
--   then re-run apply_pooled_deposit_to_contract from 00576_apply_pooled_deposit_at_activation.sql
--   (only before any standalone transfer exists: ALTER TABLE deposit_transfers
--    ALTER COLUMN exit_settlement_id SET NOT NULL).

ALTER TABLE deposit_transfers ALTER COLUMN exit_settlement_id DROP NOT NULL;

-- Pool less what every contract not yet ended still needs (same rule as
-- compute_pooled_deposit_applicable in 00726). Not clamped: a negative figure
-- means the pool no longer covers those contracts.
CREATE OR REPLACE FUNCTION deposit_unallocated(p_lead_id UUID)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_any UUID;
  v_available NUMERIC;
  v_required NUMERIC;
BEGIN
  SELECT id INTO v_any FROM contracts WHERE lead_id = p_lead_id ORDER BY created_at LIMIT 1;
  IF v_any IS NULL THEN RETURN 0; END IF;

  SELECT b.available INTO v_available FROM get_deposit_available_balance(v_any) b;

  SELECT COALESCE(SUM(
    CASE
      WHEN c.status IN ('active', 'renewal_in_progress', 'expired') THEN
        CASE WHEN COALESCE(c.security_deposit_amount, 0) > 0 THEN c.security_deposit_amount
             ELSE ROUND(COALESCE(c.security_deposit_months, 0) * COALESCE(c.subtotal, c.total_amount, 0), 2)
        END
      WHEN c.proposal_id IS NOT NULL
        THEN COALESCE((SELECT p.security_deposit_amount FROM proposals p WHERE p.id = c.proposal_id), 0)
      ELSE COALESCE(c.security_deposit_amount, 0)
    END
  ), 0)
  INTO v_required
  FROM contracts c
  WHERE c.lead_id = p_lead_id AND c.status NOT IN ('terminated', 'renewed');

  RETURN COALESCE(v_available, 0) - v_required;
END;
$$;

-- Map part of the pool to a contract. p_amount NULL keeps the old behaviour
-- (the most that can be applied). A chosen amount may be lower, never higher.
DROP FUNCTION IF EXISTS apply_pooled_deposit_to_contract(UUID, UUID);
CREATE OR REPLACE FUNCTION apply_pooled_deposit_to_contract(
  p_contract_id UUID,
  p_applied_by UUID,
  p_amount NUMERIC DEFAULT NULL
)
RETURNS TABLE(success BOOLEAN, error TEXT, applied_amount NUMERIC, own_required NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead_id UUID;
  v_use NUMERIC;
  r RECORD;
BEGIN
  SELECT lead_id INTO v_lead_id FROM contracts WHERE id = p_contract_id;
  IF v_lead_id IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Contract not found'::TEXT, NULL::NUMERIC, NULL::NUMERIC;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || v_lead_id::text));

  SELECT * INTO r FROM compute_pooled_deposit_applicable(p_contract_id);

  IF r.applicable IS NULL OR r.applicable <= 0 THEN
    RETURN QUERY SELECT FALSE, COALESCE(r.reason, 'Nothing to apply')::TEXT, 0::NUMERIC, r.own_required;
    RETURN;
  END IF;

  v_use := COALESCE(p_amount, r.applicable);
  IF v_use <= 0 THEN
    RETURN QUERY SELECT FALSE, 'Amount must be greater than zero'::TEXT, 0::NUMERIC, r.own_required;
    RETURN;
  END IF;
  IF v_use > r.applicable + 0.01 THEN
    RETURN QUERY SELECT FALSE,
      format('At most %s can be applied to this contract', ROUND(r.applicable, 2))::TEXT, 0::NUMERIC, r.own_required;
    RETURN;
  END IF;
  v_use := ROUND(LEAST(v_use, r.applicable), 2);

  UPDATE contracts
  SET deposit_pool_applied_amount = v_use,
      deposit_pool_applied_at = NOW(),
      deposit_pool_applied_by = p_applied_by
  WHERE id = p_contract_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_use, r.own_required;
END;
$$;

-- Ask to move free deposit to another customer. Reserves the amount at once.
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
  v_free NUMERIC;
  v_id UUID;
BEGIN
  IF p_from_lead_id = p_to_lead_id THEN
    RETURN QUERY SELECT FALSE, 'Choose a different customer to receive the deposit'::TEXT, NULL::UUID; RETURN;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN QUERY SELECT FALSE, 'Amount must be greater than zero'::TEXT, NULL::UUID; RETURN;
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN
    RETURN QUERY SELECT FALSE, 'A reason is required'::TEXT, NULL::UUID; RETURN;
  END IF;
  -- The pool is read through a contract, so the receiver needs one.
  IF NOT EXISTS (SELECT 1 FROM contracts WHERE lead_id = p_to_lead_id) THEN
    RETURN QUERY SELECT FALSE, 'The receiving customer has no contract yet. Create its contract first.'::TEXT, NULL::UUID; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || p_from_lead_id::text));

  v_free := GREATEST(deposit_unallocated(p_from_lead_id), 0);
  IF p_amount > v_free + 0.01 THEN
    RETURN QUERY SELECT FALSE,
      format('Only %s is free to move. Release the deposit from the finished contract first, or ask for less.', ROUND(v_free, 2))::TEXT,
      NULL::UUID;
    RETURN;
  END IF;

  INSERT INTO deposit_transfers (from_lead_id, to_lead_id, amount, reason, proof_path, requested_by, exit_settlement_id)
  VALUES (p_from_lead_id, p_to_lead_id, ROUND(p_amount, 2), btrim(p_reason), p_proof_path, p_requested_by, NULL)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_id;
END;
$$;

-- A different admin approves. Settlement-linked transfers are approved with
-- their settlement, so this refuses them.
CREATE OR REPLACE FUNCTION approve_deposit_transfer(p_transfer_id UUID, p_approved_by UUID)
RETURNS TABLE(success BOOLEAN, error TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t deposit_transfers%ROWTYPE;
  v_role TEXT;
BEGIN
  SELECT * INTO t FROM deposit_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF t.id IS NULL THEN RETURN QUERY SELECT FALSE, 'Transfer not found'::TEXT; RETURN; END IF;
  IF t.exit_settlement_id IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, 'This move is approved together with its exit settlement'::TEXT; RETURN;
  END IF;
  IF t.status <> 'pending_approval' THEN
    RETURN QUERY SELECT FALSE, format('Not awaiting approval (status: %s)', t.status)::TEXT; RETURN;
  END IF;

  SELECT role INTO v_role FROM users WHERE id = p_approved_by;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RETURN QUERY SELECT FALSE, 'Only an admin can approve moving a deposit to another customer'::TEXT; RETURN;
  END IF;
  IF t.requested_by = p_approved_by THEN
    RETURN QUERY SELECT FALSE, 'An admin other than the requester has to approve this'::TEXT; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || t.from_lead_id::text));

  -- This amount is already held back from the pool, so what is left must not
  -- be negative: the contracts still need their deposits after the move.
  IF deposit_unallocated(t.from_lead_id) < -0.01 THEN
    RETURN QUERY SELECT FALSE, 'The free deposit has changed since this was requested. Reject it and ask again.'::TEXT; RETURN;
  END IF;

  UPDATE deposit_transfers
  SET status = 'approved', approved_by = p_approved_by, approved_at = NOW()
  WHERE id = t.id;

  RETURN QUERY SELECT TRUE, NULL::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION reject_deposit_transfer(p_transfer_id UUID, p_by UUID, p_reason TEXT)
RETURNS TABLE(success BOOLEAN, error TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t deposit_transfers%ROWTYPE;
  v_role TEXT;
BEGIN
  SELECT * INTO t FROM deposit_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF t.id IS NULL THEN RETURN QUERY SELECT FALSE, 'Transfer not found'::TEXT; RETURN; END IF;
  IF t.exit_settlement_id IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, 'Return the exit settlement instead'::TEXT; RETURN;
  END IF;
  IF t.status <> 'pending_approval' THEN
    RETURN QUERY SELECT FALSE, format('Not awaiting approval (status: %s)', t.status)::TEXT; RETURN;
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) = 0 THEN
    RETURN QUERY SELECT FALSE, 'A reason is required'::TEXT; RETURN;
  END IF;

  SELECT role INTO v_role FROM users WHERE id = p_by;
  IF v_role IS DISTINCT FROM 'admin' AND t.requested_by <> p_by THEN
    RETURN QUERY SELECT FALSE, 'Only an admin or the person who asked can reject this'::TEXT; RETURN;
  END IF;

  UPDATE deposit_transfers
  SET status = 'rejected', rejected_by = p_by, rejected_at = NOW(), rejection_reason = btrim(p_reason)
  WHERE id = t.id;

  RETURN QUERY SELECT TRUE, NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION deposit_unallocated(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION apply_pooled_deposit_to_contract(UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION approve_deposit_transfer(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION reject_deposit_transfer(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION deposit_unallocated(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION apply_pooled_deposit_to_contract(UUID, UUID, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION request_deposit_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION approve_deposit_transfer(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION reject_deposit_transfer(UUID, UUID, TEXT) TO service_role;
