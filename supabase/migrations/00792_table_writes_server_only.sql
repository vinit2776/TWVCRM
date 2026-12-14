-- Signed-in users could write money and contract tables directly through the
-- Supabase API, skipping every rule the app enforces. All app writes now go
-- through the server (service role, which ignores RLS), so the write policies
-- go. Read policies are unchanged.
--
-- APPLY ONLY AFTER the matching code is deployed: the older code saves
-- contracts and proposals with the user's session, and a blocked UPDATE or
-- DELETE changes no rows without raising an error.
--
-- Rollback (restores the previous policies):
--   CREATE POLICY "Authenticated users can insert contracts" ON contracts FOR INSERT TO authenticated WITH CHECK (true);
--   CREATE POLICY "Authenticated users can update contracts" ON contracts FOR UPDATE TO authenticated USING (true);
--   CREATE POLICY "Authenticated users can delete contracts" ON contracts FOR DELETE TO authenticated USING (true);
--   CREATE POLICY auth_insert ON proposals FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);
--   CREATE POLICY auth_update ON proposals FOR UPDATE USING (auth.uid() IS NOT NULL);
--   CREATE POLICY auth_delete ON proposals FOR DELETE USING (auth.uid() IS NOT NULL);
--   CREATE POLICY "Authenticated users can insert billing_payments" ON billing_payments FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);
--   CREATE POLICY "Authenticated users can insert deposit_topups" ON deposit_topups FOR INSERT TO authenticated WITH CHECK (true);
--   CREATE POLICY "Authenticated users can update deposit_topups" ON deposit_topups FOR UPDATE TO authenticated USING (true);
--   CREATE POLICY "Authenticated users can insert deposit_adjustments" ON deposit_adjustments FOR INSERT TO authenticated WITH CHECK (true);
--   CREATE POLICY "Authenticated users can update deposit_adjustments" ON deposit_adjustments FOR UPDATE TO authenticated USING (true);
--   CREATE POLICY billing_dispatch_runs_insert ON billing_dispatch_runs FOR INSERT TO authenticated WITH CHECK (true);
--   CREATE POLICY billing_dispatch_runs_update ON billing_dispatch_runs FOR UPDATE TO authenticated USING (true);
--   CREATE POLICY billing_dispatch_jobs_insert ON billing_dispatch_jobs FOR INSERT TO authenticated WITH CHECK (true);
--   CREATE POLICY billing_dispatch_jobs_update ON billing_dispatch_jobs FOR UPDATE TO authenticated USING (true);

-- 1. Keep "who did it" in the payment-field audit (otherwise as in 00502).
CREATE OR REPLACE FUNCTION log_payment_field_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  watched_columns TEXT[];
  entity TEXT;
  col TEXT;
  old_row JSONB := to_jsonb(OLD);
  new_row JSONB := to_jsonb(NEW);
  changes JSONB := '{}'::JSONB;
  actor UUID;
  performer_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'proposals' THEN
    entity := 'proposal';
    watched_columns := ARRAY[
      'payment_status', 'payment_amount', 'payment_reference', 'payment_received_at',
      'payment_medium', 'payment_screenshot_url', 'payment_recorded_by',
      'payment_shortfall_approved_by',
      'razorpay_payment_link_id', 'razorpay_payment_link_url',
      'security_deposit_amount', 'security_deposit_months',
      'deposit_payment_status', 'deposit_payment_amount', 'deposit_payment_medium',
      'deposit_payment_reference', 'deposit_payment_received_at', 'deposit_payment_screenshot_url',
      'deposit_razorpay_link_id', 'deposit_razorpay_link_url', 'deposit_shortfall_approved_by',
      'deposit_credit_amount', 'deposit_credit_applied_at', 'deposit_credit_applied_by',
      'deposit_credit_proof_url', 'deposit_credit_reason',
      'deposit_accounted', 'deposit_accounted_at', 'deposit_accounted_by', 'deposit_accounted_proof_path',
      'deposit_waiver_requested_at', 'deposit_waiver_verified_at', 'deposit_waiver_verified_by',
      'deposit_settled_at', 'deposit_settlement_id', 'deposit_due_date'
    ];
  ELSIF TG_TABLE_NAME = 'contracts' THEN
    entity := 'contract';
    watched_columns := ARRAY[
      'deposit_carried_from', 'deposit_shortfall',
      'prorata_payment_status', 'prorata_billing_statement_id',
      'security_deposit_months',
      'security_deposit_amount', 'deposit_payment_status', 'deposit_payment_amount',
      'deposit_payment_reference', 'deposit_payment_medium', 'deposit_payment_received_at',
      'deposit_internal_notes',
      'deposit_refunded_amount', 'deposit_refunded_at', 'deposit_refund_reference'
    ];
  ELSE
    RETURN NEW;
  END IF;

  FOREACH col IN ARRAY watched_columns LOOP
    IF (old_row -> col) IS DISTINCT FROM (new_row -> col) THEN
      changes := changes || jsonb_build_object(col, jsonb_build_object('old', old_row -> col, 'new', new_row -> col));
    END IF;
  END LOOP;

  IF changes = '{}'::JSONB THEN
    RETURN NEW;
  END IF;

  BEGIN
    actor := auth.uid();
    -- A service-role write has no session; the app passes the signed-in user
    -- in a header. Trusted only from the service role, so a user's own request
    -- cannot claim to be someone else.
    IF actor IS NULL AND auth.role() = 'service_role' THEN
      actor := NULLIF(current_setting('request.headers', true)::JSON ->> 'x-actor-auth-id', '')::UUID;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    actor := NULL;
  END;

  changes := changes || jsonb_build_object(
    '_db_role', current_user,
    '_db_session_user', session_user
  );

  IF actor IS NOT NULL THEN
    SELECT id INTO performer_id FROM users WHERE auth_id = actor;
  END IF;

  INSERT INTO audit_trail (entity_type, entity_id, action, changes, performed_by)
  VALUES (entity, NEW.id, 'payment_fields_changed', changes, performer_id);

  RETURN NEW;
END;
$$;

-- 2. Drop every write policy, found by command rather than name so that a
-- policy named differently in one environment cannot survive unnoticed.
DO $$
DECLARE
  tables TEXT[] := ARRAY['contracts', 'proposals', 'billing_payments', 'deposit_topups',
                        'deposit_adjustments', 'billing_dispatch_runs', 'billing_dispatch_jobs'];
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT tablename, policyname, cmd FROM pg_policies
     WHERE schemaname = 'public' AND tablename = ANY (tables) AND cmd <> 'SELECT'
  LOOP
    -- A FOR ALL policy may also be what grants reads: stop for a person to look.
    IF pol.cmd = 'ALL' THEN
      RAISE EXCEPTION 'Policy % on % is FOR ALL; replace it by hand before applying', pol.policyname, pol.tablename;
    END IF;
    EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;
