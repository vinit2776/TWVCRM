-- 00774_payment_receipts_any_amount.sql
-- A payment receipt can be for any amount. Before this, a deposit or first
-- payment more than 10% short was refused, and one within 10% had to be
-- "approved as a shortfall", which marked the whole obligation paid and dropped
-- the balance from Receivables.
--
-- Now each receipt is recorded on its own and the obligation is marked paid
-- only when the receipts add up to it.
--
-- Deposit: a receipt is a paid row in proposal_deposit_instalments, either
-- settling an open ask (for whatever amount arrived) or standing on its own
-- (unasked = TRUE).
-- First payment without a proforma statement: proposal_first_payment_receipts.
-- (With a proforma statement the receipt goes into billing_payments as usual.)
--
-- Additive only. Rollback:
--   DROP FUNCTION IF EXISTS record_deposit_receipt(UUID, UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT);
--   DROP FUNCTION IF EXISTS record_proposal_first_payment(UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT);
--   DROP TABLE IF EXISTS proposal_first_payment_receipts;
--   ALTER TABLE proposal_deposit_instalments DROP COLUMN IF EXISTS unasked;

ALTER TABLE proposal_deposit_instalments
  ADD COLUMN IF NOT EXISTS unasked BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS proposal_first_payment_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE RESTRICT,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payment_reference TEXT,
  payment_medium TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  screenshot_url TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_first_payment_receipts_proposal
  ON proposal_first_payment_receipts(proposal_id);

ALTER TABLE proposal_first_payment_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated can read first payment receipts" ON proposal_first_payment_receipts;
CREATE POLICY "Authenticated can read first payment receipts"
  ON proposal_first_payment_receipts FOR SELECT TO authenticated USING (true);

-- ── Deposit receipt ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION record_deposit_receipt(
  p_proposal_id UUID,
  p_instalment_id UUID,
  p_amount NUMERIC,
  p_reference TEXT,
  p_medium TEXT,
  p_paid_at TIMESTAMPTZ,
  p_screenshot TEXT,
  p_recorded_by UUID,
  p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p proposals%ROWTYPE;
  i proposal_deposit_instalments%ROWTYPE;
  r RECORD;
  v_required NUMERIC;
  v_paid NUMERIC;
  v_awaiting NUMERIC;
  v_balance NUMERIC;
  v_seq INTEGER;
  v_id UUID := p_instalment_id;
  v_res JSONB;
  v_links TEXT[] := ARRAY[]::TEXT[];
  v_withdrawn INTEGER := 0;
BEGIN
  SELECT * INTO p FROM proposals WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'proposal_not_found'); END IF;
  IF p.status NOT IN ('draft', 'sent', 'viewed', 'accepted') THEN
    RETURN jsonb_build_object('success', false, 'error', 'proposal_not_open');
  END IF;
  IF p.deposit_payment_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'deposit_not_pending');
  END IF;
  IF EXISTS (SELECT 1 FROM proposal_deposit_refunds
             WHERE proposal_id = p_proposal_id AND status IN ('pending_approval', 'approved', 'paid')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'refund_in_progress');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_amount'); END IF;

  v_required := GREATEST(0,
    COALESCE(p.security_deposit_amount, 0) + COALESCE(p.deposit_exception_amount, 0) - COALESCE(p.deposit_credit_amount, 0));
  SELECT COALESCE(SUM(paid_amount), 0) INTO v_paid
    FROM proposal_deposit_instalments WHERE proposal_id = p_proposal_id AND status = 'paid';
  v_balance := v_required - v_paid;
  IF p_amount > v_balance THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount_exceeds_balance', 'balance', v_balance);
  END IF;

  -- The same receipt entered twice: same reference and amount, or, with no
  -- reference, the same person entering the same amount within two minutes.
  IF EXISTS (
    SELECT 1 FROM proposal_deposit_instalments d
    WHERE d.proposal_id = p_proposal_id AND d.status = 'paid' AND d.paid_amount = p_amount
      AND CASE WHEN NULLIF(btrim(COALESCE(p_reference, '')), '') IS NOT NULL
               THEN lower(btrim(d.payment_reference)) = lower(btrim(p_reference))
               ELSE d.payment_reference IS NULL AND d.recorded_by = p_recorded_by
                    AND d.updated_at > NOW() - INTERVAL '2 minutes' END
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'duplicate_receipt');
  END IF;

  IF v_id IS NULL THEN
    SELECT COALESCE(MAX(seq), 0) + 1 INTO v_seq FROM proposal_deposit_instalments WHERE proposal_id = p_proposal_id;
    INSERT INTO proposal_deposit_instalments (proposal_id, seq, amount, internal_note, requested_by, unasked)
      VALUES (p_proposal_id, v_seq, p_amount, p_notes, p_recorded_by, TRUE)
      RETURNING id INTO v_id;
  ELSE
    SELECT * INTO i FROM proposal_deposit_instalments WHERE id = v_id AND proposal_id = p_proposal_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'instalment_not_found'); END IF;
    IF i.status <> 'requested' THEN RETURN jsonb_build_object('success', false, 'error', 'not_open'); END IF;
    IF i.razorpay_link_id IS NOT NULL THEN v_links := v_links || i.razorpay_link_id; END IF;
  END IF;

  v_res := record_deposit_instalment_paid(v_id, p_amount, p_reference, p_medium, p_paid_at, p_screenshot, p_recorded_by, p_notes);
  IF NOT COALESCE((v_res->>'success')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'deposit receipt could not be recorded: %', v_res->>'error';
  END IF;

  -- Open asks that together exceed what is now left would let the customer
  -- overpay: withdraw the newest ones until they fit.
  v_balance := v_balance - p_amount;
  FOR r IN SELECT id, amount, razorpay_link_id FROM proposal_deposit_instalments
           WHERE proposal_id = p_proposal_id AND status = 'requested' ORDER BY seq DESC LOOP
    SELECT COALESCE(SUM(amount), 0) INTO v_awaiting
      FROM proposal_deposit_instalments WHERE proposal_id = p_proposal_id AND status = 'requested';
    EXIT WHEN v_awaiting <= v_balance;
    UPDATE proposal_deposit_instalments SET
      status = 'cancelled', cancelled_at = NOW(), cancelled_by = p_recorded_by,
      cancel_reason = 'Withdrawn: a receipt left less to collect than this request', updated_at = NOW()
    WHERE id = r.id;
    v_withdrawn := v_withdrawn + 1;
    IF r.razorpay_link_id IS NOT NULL THEN v_links := v_links || r.razorpay_link_id; END IF;
  END LOOP;

  RETURN v_res || jsonb_build_object(
    'instalment_id', v_id, 'balance', v_balance, 'withdrawn', v_withdrawn, 'cancel_link_ids', to_jsonb(v_links));
END;
$$;

-- ── First payment receipt (no proforma statement) ────────────────────────────
CREATE OR REPLACE FUNCTION record_proposal_first_payment(
  p_proposal_id UUID,
  p_amount NUMERIC,
  p_reference TEXT,
  p_medium TEXT,
  p_received_at TIMESTAMPTZ,
  p_screenshot TEXT,
  p_recorded_by UUID,
  p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p proposals%ROWTYPE;
  v_expected NUMERIC;
  v_paid NUMERIC;
  v_complete BOOLEAN;
BEGIN
  SELECT * INTO p FROM proposals WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'proposal_not_found'); END IF;
  IF p.payment_status = 'paid' THEN RETURN jsonb_build_object('success', false, 'error', 'already_paid'); END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_amount'); END IF;

  IF EXISTS (
    SELECT 1 FROM proposal_first_payment_receipts f
    WHERE f.proposal_id = p_proposal_id AND f.amount = p_amount
      AND CASE WHEN NULLIF(btrim(COALESCE(p_reference, '')), '') IS NOT NULL
               THEN lower(btrim(f.payment_reference)) = lower(btrim(p_reference))
               ELSE f.payment_reference IS NULL AND f.recorded_by = p_recorded_by
                    AND f.created_at > NOW() - INTERVAL '2 minutes' END
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'duplicate_receipt');
  END IF;

  INSERT INTO proposal_first_payment_receipts
    (proposal_id, amount, payment_reference, payment_medium, received_at, screenshot_url, notes, recorded_by)
  VALUES
    (p_proposal_id, p_amount, NULLIF(btrim(COALESCE(p_reference, '')), ''), p_medium,
     COALESCE(p_received_at, NOW()), p_screenshot, p_notes, p_recorded_by);

  SELECT COALESCE(SUM(amount), 0) INTO v_paid
    FROM proposal_first_payment_receipts WHERE proposal_id = p_proposal_id;
  v_expected := COALESCE(p.total_amount, 0);
  v_complete := v_expected <= 0 OR v_paid >= v_expected;

  IF v_complete THEN
    UPDATE proposals SET
      payment_status = 'paid',
      payment_amount = v_paid,
      payment_reference = p_reference,
      payment_medium = p_medium,
      payment_received_at = COALESCE(p_received_at, NOW()),
      payment_screenshot_url = p_screenshot,
      payment_internal_notes = p_notes,
      payment_recorded_by = p_recorded_by
    WHERE id = p_proposal_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'complete', v_complete, 'paid', v_paid,
    'balance', GREATEST(0, v_expected - v_paid));
END;
$$;

REVOKE ALL ON FUNCTION record_deposit_receipt(UUID, UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION record_proposal_first_payment(UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_deposit_receipt(UUID, UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION record_proposal_first_payment(UUID, NUMERIC, TEXT, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
