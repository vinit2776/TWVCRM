-- Lump-sum receipts: one bank receipt from an aggregator (or a customer with
-- several cases) settling several open invoices at once, oldest first.
--
-- billing_receipts is the bank receipt; each invoice it settles gets an ordinary
-- billing_payments row linked back through receipt_id, so settlement, receivables
-- and reminders keep working off billing_payments exactly as before.
--
-- record_billing_receipt_atomic locks every affected statement (in id order, so
-- two receipts cannot deadlock), rechecks balances and the party under the lock,
-- and writes the receipt and all payments or nothing. A repeated idempotency key
-- returns the original receipt instead of recording it twice. Credit is measured
-- as in 00603: cash plus TDS against the whole-rupee total, one rupee of slack.
--
-- Number is provisional: renumber after main's latest at merge.
-- Rollback: DROP FUNCTION record_billing_receipt_atomic(JSONB, JSONB);
--   ALTER TABLE billing_payments DROP COLUMN receipt_id; DROP TABLE billing_receipts;
--   (payment rows already written stay valid on their own).

CREATE TABLE billing_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregator_id UUID REFERENCES aggregators(id) ON DELETE RESTRICT,
  case_id UUID REFERENCES cases(id) ON DELETE RESTRICT,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payment_date DATE NOT NULL,
  payment_mode TEXT NOT NULL,
  reference TEXT,
  proof_path TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT billing_receipts_one_party CHECK ((aggregator_id IS NOT NULL) <> (case_id IS NOT NULL))
);

CREATE INDEX idx_billing_receipts_aggregator ON billing_receipts (aggregator_id) WHERE aggregator_id IS NOT NULL;
CREATE INDEX idx_billing_receipts_case ON billing_receipts (case_id) WHERE case_id IS NOT NULL;

ALTER TABLE billing_receipts ENABLE ROW LEVEL SECURITY;
-- Writes only through the service role (the function below).
CREATE POLICY billing_receipts_select ON billing_receipts FOR SELECT TO authenticated USING (true);

ALTER TABLE billing_payments ADD COLUMN receipt_id UUID REFERENCES billing_receipts(id) ON DELETE RESTRICT;
CREATE INDEX idx_billing_payments_receipt ON billing_payments (receipt_id) WHERE receipt_id IS NOT NULL;

-- p_receipt: {aggregator_id | case_id, amount, payment_date, payment_mode, reference,
--             proof_path, notes, recorded_by, idempotency_key}
-- p_allocations: [{statement_id, amount, tds_amount, tds_section}]
CREATE OR REPLACE FUNCTION record_billing_receipt_atomic(p_receipt JSONB, p_allocations JSONB)
RETURNS TABLE(success BOOLEAN, error_code TEXT, error_detail TEXT, receipt_id UUID, duplicate BOOLEAN)
LANGUAGE plpgsql AS $$
DECLARE
  v_key        TEXT := p_receipt->>'idempotency_key';
  v_agg        UUID := NULLIF(p_receipt->>'aggregator_id', '')::UUID;
  v_case       UUID := NULLIF(p_receipt->>'case_id', '')::UUID;
  v_amount     NUMERIC := (p_receipt->>'amount')::NUMERIC;
  v_existing   UUID;
  v_ids        UUID[];
  v_count      INT;
  v_cash_sum   NUMERIC := 0;
  v_receipt    UUID;
  a            JSONB;
  s            RECORD;
  v_cash       NUMERIC;
  v_tds        NUMERIC;
  v_settled    NUMERIC;
  v_party_ok   BOOLEAN;
BEGIN
  IF v_key IS NULL OR length(v_key) = 0 THEN
    RETURN QUERY SELECT FALSE, 'IDEMPOTENCY_KEY_REQUIRED'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;

  SELECT br.id INTO v_existing FROM billing_receipts br WHERE br.idempotency_key = v_key;
  IF FOUND THEN
    RETURN QUERY SELECT TRUE, NULL::TEXT, NULL::TEXT, v_existing, TRUE; RETURN;
  END IF;

  IF (v_agg IS NULL) = (v_case IS NULL) THEN
    RETURN QUERY SELECT FALSE, 'PARTY_REQUIRED'::TEXT, 'Give exactly one of aggregator_id or case_id'::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RETURN QUERY SELECT FALSE, 'BAD_AMOUNT'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;
  IF jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RETURN QUERY SELECT FALSE, 'NO_ALLOCATIONS'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;

  SELECT array_agg(DISTINCT (x->>'statement_id')::UUID) INTO v_ids FROM jsonb_array_elements(p_allocations) x;
  IF cardinality(v_ids) <> jsonb_array_length(p_allocations) THEN
    RETURN QUERY SELECT FALSE, 'DUPLICATE_STATEMENT'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;

  -- Lock in id order so two overlapping receipts cannot deadlock.
  PERFORM 1 FROM billing_statements bs WHERE bs.id = ANY(v_ids) ORDER BY bs.id FOR UPDATE;
  SELECT count(*) INTO v_count FROM billing_statements bs WHERE bs.id = ANY(v_ids);
  IF v_count <> cardinality(v_ids) THEN
    RETURN QUERY SELECT FALSE, 'STATEMENT_NOT_FOUND'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;

  FOR a IN SELECT * FROM jsonb_array_elements(p_allocations) LOOP
    v_cash := COALESCE((a->>'amount')::NUMERIC, 0);
    v_tds  := COALESCE((a->>'tds_amount')::NUMERIC, 0);

    SELECT bs.id, bs.statement_number, bs.total_amount, bs.status, bs.statement_type, bs.voided_at,
           bs.written_off_at, bs.aggregator_id, bs.case_id
      INTO s FROM billing_statements bs WHERE bs.id = (a->>'statement_id')::UUID;

    IF s.voided_at IS NOT NULL OR s.written_off_at IS NOT NULL OR s.status = 'draft'
       OR s.statement_type = 'deposit_adjustment' THEN
      RETURN QUERY SELECT FALSE, 'STATEMENT_NOT_PAYABLE'::TEXT, s.statement_number::TEXT, NULL::UUID, FALSE; RETURN;
    END IF;

    v_party_ok := (v_agg IS NOT NULL AND s.aggregator_id = v_agg)
               OR (v_case IS NOT NULL AND s.case_id = v_case)
               OR (v_agg IS NOT NULL AND s.case_id IN (SELECT c.id FROM cases c WHERE c.aggregator_id = v_agg AND c.bill_to = 'aggregator'));
    IF NOT v_party_ok THEN
      RETURN QUERY SELECT FALSE, 'WRONG_PARTY'::TEXT, s.statement_number::TEXT, NULL::UUID, FALSE; RETURN;
    END IF;

    IF v_cash <= 0 OR v_tds < 0 THEN
      RETURN QUERY SELECT FALSE, 'BAD_ALLOCATION'::TEXT, s.statement_number::TEXT, NULL::UUID, FALSE; RETURN;
    END IF;

    SELECT COALESCE(SUM(bp.amount + COALESCE(bp.tds_amount, 0)), 0) INTO v_settled
      FROM billing_payments bp WHERE bp.billing_statement_id = s.id;
    IF v_cash + v_tds > ROUND(COALESCE(s.total_amount, 0)) - v_settled + 1 THEN
      RETURN QUERY SELECT FALSE, 'OVERPAYMENT'::TEXT, s.statement_number::TEXT, NULL::UUID, FALSE; RETURN;
    END IF;

    v_cash_sum := v_cash_sum + v_cash;
  END LOOP;

  IF v_cash_sum <> v_amount THEN
    RETURN QUERY SELECT FALSE, 'ALLOCATION_MISMATCH'::TEXT, NULL::TEXT, NULL::UUID, FALSE; RETURN;
  END IF;

  INSERT INTO billing_receipts (aggregator_id, case_id, amount, payment_date, payment_mode, reference,
                                proof_path, notes, recorded_by, idempotency_key)
  VALUES (v_agg, v_case, v_amount, (p_receipt->>'payment_date')::DATE, p_receipt->>'payment_mode',
          p_receipt->>'reference', p_receipt->>'proof_path', p_receipt->>'notes',
          NULLIF(p_receipt->>'recorded_by', '')::UUID, v_key)
  RETURNING id INTO v_receipt;

  INSERT INTO billing_payments (billing_statement_id, amount, payment_date, payment_mode, payment_reference,
                                proof_path, notes, tds_amount, tds_section, recorded_by, receipt_id)
  SELECT (x->>'statement_id')::UUID, (x->>'amount')::NUMERIC, (p_receipt->>'payment_date')::DATE,
         p_receipt->>'payment_mode', p_receipt->>'reference', p_receipt->>'proof_path', p_receipt->>'notes',
         COALESCE((x->>'tds_amount')::NUMERIC, 0), NULLIF(x->>'tds_section', ''),
         NULLIF(p_receipt->>'recorded_by', '')::UUID, v_receipt
    FROM jsonb_array_elements(p_allocations) x;

  RETURN QUERY SELECT TRUE, NULL::TEXT, NULL::TEXT, v_receipt, FALSE;
END;
$$;

REVOKE ALL ON FUNCTION record_billing_receipt_atomic(JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_billing_receipt_atomic(JSONB, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
