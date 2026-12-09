-- SECURITY DEFINER functions run as their owner and skip RLS, and Supabase
-- grants EXECUTE on every new function to anon and authenticated by default.
-- These were therefore callable straight from the browser with the public key,
-- with no check on who was calling.
--
-- Apply AFTER the code in the same PR is deployed: /api/help-chat used to call
-- increment_help_chat_usage with the signed-in user's client.
--
-- Functions are matched by name so that every overload is covered.

-- 1. Server-only: every app caller uses the service role. Functions that call
--    these internally are SECURITY DEFINER, so they keep working.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (
        'approve_deposit_adjustment',
        'cancel_deposit_topup',
        'claim_dispatch_batch',
        'create_deposit_topup_link',
        'get_deposit_available_balance',
        'increment_dispatch_run_counters',
        'increment_email_count',
        'increment_help_chat_usage',
        'mark_deposit_topup_paid',
        'mark_deposit_topup_paid_manual',
        'record_deposit_topup_manual',
        'recover_stale_dispatch_jobs',
        'reject_deposit_adjustment',
        'request_deposit_adjustment',
        'resolve_deposit_source_contract',
        'reverse_deposit_adjustment',
        'reverse_deposit_topup'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- 2. List searches: /api/contracts and /api/proposals call these as the signed-in
--    user, who can already read the underlying tables. Only anon is shut out.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('search_contracts', 'search_proposals')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;

-- Rollback: GRANT EXECUTE ON FUNCTION <name>(<args>) TO PUBLIC, anon, authenticated;
