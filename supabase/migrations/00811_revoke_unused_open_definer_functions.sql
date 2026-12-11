-- Follow-up to 00791. Two more SECURITY DEFINER functions were executable by
-- anon and signed-in users on production. Neither is called by any app code
-- (searched src on main and the whole git history), so nothing needs to change
-- in the app:
--   apply_deposit_topup_exception  rewrites a pending deposit top-up's amount
--                                  with no check on who is calling.
--   get_pipeline_counts            counts leads by status for anyone, past RLS.
-- They stay available to the service role in case they are wanted later.
--
-- Rollback:
--   GRANT EXECUTE ON FUNCTION <name>(<args>) TO PUBLIC, anon, authenticated;

DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('apply_deposit_topup_exception', 'get_pipeline_counts')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
