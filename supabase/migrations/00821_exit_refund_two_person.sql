-- 00821: a deposit refund needs two people — the person who sends it for
-- approval can never also approve it.
--
-- 1. approve_exit_settlement: 00773 only refused the sender when the
--    settlement moved money to another customer (transfer_amount > 0). Now
--    any settlement that pays a refund or moves money is refused for the
--    sender. A nil / owed-only settlement (nothing leaves) is unchanged.
-- 2. approve_deposit_refund (walk-away refund, 00650): same rule, the person
--    who requested it can't approve it (error 'same_person').
--
-- Roles are unchanged: send = admin/manager/sales_rep, approve = admin,
-- pay = accounts/admin.
--
-- Rollback: re-run the approve_exit_settlement body from 00773 and the
-- approve_deposit_refund body from 00650.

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
  -- Two people for any money leaving the customer: whoever sent it for
  -- approval can't also approve it (00821; was transfers only).
  IF (v_s.refund_amount > 0 OR v_s.transfer_amount > 0) AND v_s.cleared_by = p_approved_by THEN
    RETURN QUERY SELECT FALSE, 'You sent this for approval, so another admin has to approve it', NULL::TEXT; RETURN;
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

CREATE OR REPLACE FUNCTION approve_deposit_refund(p_refund_id UUID, p_actor UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_r proposal_deposit_refunds%ROWTYPE;
BEGIN
  IF (SELECT role FROM users WHERE id = p_actor) IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('success', false, 'error', 'admin_only');
  END IF;
  SELECT * INTO v_r FROM proposal_deposit_refunds WHERE id = p_refund_id FOR UPDATE;
  IF v_r.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'refund_not_found'); END IF;
  IF v_r.status <> 'pending_approval' THEN RETURN jsonb_build_object('success', false, 'error', 'not_pending'); END IF;
  IF v_r.requested_by = p_actor THEN RETURN jsonb_build_object('success', false, 'error', 'same_person'); END IF;
  UPDATE proposal_deposit_refunds SET status = 'approved', approved_by = p_actor, approved_at = NOW(), updated_at = NOW() WHERE id = p_refund_id;
  RETURN jsonb_build_object('success', true, 'proposal_id', v_r.proposal_id, 'amount', v_r.amount);
END $$;

REVOKE ALL ON FUNCTION approve_exit_settlement(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION approve_exit_settlement(UUID, UUID) TO service_role;
REVOKE ALL ON FUNCTION approve_deposit_refund(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION approve_deposit_refund(UUID, UUID) TO service_role;
