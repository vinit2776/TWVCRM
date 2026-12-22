-- Deposit adjustments on invoices that are not on a contract.
--
-- The deposit pool has been per customer since 00502, but a request still
-- started from billing_statements.contract_id. An ad-hoc invoice
-- (proforma_invoices, e.g. a damage charge) is linked to the customer, not a
-- contract, so the lookup found nothing and the option was greyed out even
-- when the customer had money on deposit.
--
-- resolve_statement_deposit_contract gives the contract a request is filed
-- under: the statement's own contract, else the contract the ad-hoc invoice
-- is attributed to, else the customer's most recent contract. Filing it under
-- a contract keeps approval, reversal, Waiting for you and the exit settlement
-- working unchanged.
--
-- Also: a request, and its approval, may not exceed what is still owed on the
-- invoice (counting requests already waiting), so two requests, or a request
-- and a cash receipt, can no longer settle the same invoice twice.
--
-- Rollback: re-run request_deposit_adjustment from 00773_deposit_release.sql
-- and approve_deposit_adjustment from 00359_deposit_adjustments.sql, then
--   DROP FUNCTION resolve_statement_deposit_contract(UUID);
--   DROP FUNCTION deposit_adjustment_statement_room(UUID, UUID);

CREATE OR REPLACE FUNCTION resolve_statement_deposit_contract(p_statement_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    bs.contract_id,
    pi.contract_id,
    (SELECT c.id FROM contracts c
      WHERE c.lead_id = pi.lead_id
      ORDER BY c.created_at DESC
      LIMIT 1)
  )
  FROM billing_statements bs
  LEFT JOIN proforma_invoices pi ON pi.id = bs.invoice_id
  WHERE bs.id = p_statement_id;
$$;

-- What a deposit adjustment may still settle on a statement: the rounded total
-- less recorded payments (TDS included, as record_billing_payment_guarded
-- counts them) less other adjustments still waiting for approval.
-- p_exclude_adjustment_id leaves out the adjustment being approved.
CREATE OR REPLACE FUNCTION deposit_adjustment_statement_room(
  p_statement_id UUID,
  p_exclude_adjustment_id UUID DEFAULT NULL
)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ROUND(COALESCE(bs.total_amount, 0))
    - COALESCE((SELECT SUM(bp.amount + COALESCE(bp.tds_amount, 0))
                FROM billing_payments bp WHERE bp.billing_statement_id = bs.id), 0)
    - COALESCE((SELECT SUM(da.amount)
                FROM deposit_adjustments da
                WHERE da.billing_statement_id = bs.id
                  AND da.status = 'pending_approval'
                  AND da.id IS DISTINCT FROM p_exclude_adjustment_id), 0)
  FROM billing_statements bs
  WHERE bs.id = p_statement_id;
$$;

-- As 00773, except: the statement may belong to the contract through its
-- ad-hoc invoice's customer (see resolve_statement_deposit_contract), and the
-- amount is capped at what is still owed on it.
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
  v_room NUMERIC;
  v_new_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN QUERY SELECT FALSE, 'Amount must be greater than zero', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  -- Locks the statement so two requests, or a request and a receipt, are
  -- measured one after the other.
  SELECT bs.status INTO v_statement_status
  FROM billing_statements bs WHERE bs.id = p_billing_statement_id
  FOR UPDATE;

  IF v_statement_status IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Billing statement not found', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  IF resolve_statement_deposit_contract(p_billing_statement_id) IS DISTINCT FROM p_contract_id THEN
    RETURN QUERY SELECT FALSE, 'Billing statement does not belong to this customer''s contract', NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  IF v_statement_status NOT IN ('finalized', 'exported') THEN
    RETURN QUERY SELECT FALSE,
      'Statement must be finalized or exported before recording a deposit adjustment',
      NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  v_room := deposit_adjustment_statement_room(p_billing_statement_id, NULL);
  IF p_amount > v_room + 1 THEN
    RETURN QUERY SELECT FALSE,
      format('Amount is more than is still owed on this invoice (%s, after payments and requests already waiting)', GREATEST(ROUND(v_room, 2), 0)),
      NULL::UUID, NULL::NUMERIC;
    RETURN;
  END IF;

  SELECT lead_id INTO v_lead_id FROM contracts WHERE id = p_contract_id;

  PERFORM pg_advisory_xact_lock(hashtext('deposit_pool:' || v_lead_id::text));

  SELECT * INTO v_pool FROM get_deposit_available_balance(p_contract_id);

  IF v_pool.deposit_collected <= 0 THEN
    RETURN QUERY SELECT FALSE, 'No paid deposit found for this customer', NULL::UUID, NULL::NUMERIC;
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

-- As 00359, plus: refuses when the invoice has since been paid by other means,
-- so approving cannot over-credit it.
CREATE OR REPLACE FUNCTION approve_deposit_adjustment(
  p_adjustment_id UUID,
  p_approved_by UUID
)
RETURNS TABLE(success BOOLEAN, error TEXT, billing_payment_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_adj RECORD;
  v_approver_role TEXT;
  v_statement_status TEXT;
  v_room NUMERIC;
  v_payment_id UUID;
BEGIN
  SELECT * INTO v_adj FROM deposit_adjustments WHERE id = p_adjustment_id FOR UPDATE;

  IF v_adj IS NULL THEN
    RETURN QUERY SELECT FALSE, 'Adjustment not found', NULL::UUID;
    RETURN;
  END IF;

  IF v_adj.status != 'pending_approval' THEN
    RETURN QUERY SELECT FALSE, format('Adjustment is not pending approval (status: %s)', v_adj.status), NULL::UUID;
    RETURN;
  END IF;

  IF v_adj.requested_by = p_approved_by THEN
    RETURN QUERY SELECT FALSE, 'The requester cannot approve their own adjustment', NULL::UUID;
    RETURN;
  END IF;

  SELECT role INTO v_approver_role FROM users WHERE id = p_approved_by;

  IF v_approver_role IS NULL OR v_approver_role NOT IN ('admin', 'manager') THEN
    RETURN QUERY SELECT FALSE, 'Only admin or manager can approve a deposit adjustment', NULL::UUID;
    RETURN;
  END IF;

  SELECT status INTO v_statement_status FROM billing_statements
  WHERE id = v_adj.billing_statement_id
  FOR UPDATE;

  IF v_statement_status IS NULL OR v_statement_status NOT IN ('finalized', 'exported') THEN
    RETURN QUERY SELECT FALSE,
      format('Statement is no longer finalized/exported (status: %s) — cannot approve', v_statement_status),
      NULL::UUID;
    RETURN;
  END IF;

  v_room := deposit_adjustment_statement_room(v_adj.billing_statement_id, v_adj.id);
  IF v_adj.amount > v_room + 1 THEN
    RETURN QUERY SELECT FALSE,
      format('The invoice now has only %s left to settle (payments were recorded after this request). Reject this request and raise a new one if needed.', GREATEST(ROUND(v_room, 2), 0)),
      NULL::UUID;
    RETURN;
  END IF;

  INSERT INTO billing_payments (
    billing_statement_id, amount, payment_date, payment_mode,
    payment_reference, notes, recorded_by
  ) VALUES (
    v_adj.billing_statement_id, v_adj.amount, CURRENT_DATE, 'deposit_adjustment',
    v_adj.id::TEXT, 'Adjustment against security deposit', p_approved_by
  ) RETURNING id INTO v_payment_id;

  UPDATE deposit_adjustments SET
    status = 'approved',
    approved_by = p_approved_by,
    approved_at = NOW(),
    billing_payment_id = v_payment_id,
    updated_at = NOW()
  WHERE id = p_adjustment_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, v_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION resolve_statement_deposit_contract(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION deposit_adjustment_statement_room(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resolve_statement_deposit_contract(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION deposit_adjustment_statement_room(UUID, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
