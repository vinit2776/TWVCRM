-- 00835: one "sent for approval at" clock per approval kind.
--
-- The coming 14-day approval expiry needs to know when a request started waiting.
-- created_at is wrong for that: a request that is rejected (or sent back) and then
-- resubmitted keeps its old created_at, so it would expire again the same night.
--
-- submitted_at is set by a trigger whenever a row ENTERS its waiting state (insert
-- straight into it, or an update that moves it in), and only then. Moving between two
-- waiting states (petty cash pending_manager -> pending_admin, rent pending -> on_hold)
-- also restarts it, so each approver gets their own full window. Edits while waiting
-- leave it alone.
--
-- Kinds that already carry their own clock are left out: approval_requests
-- (requested_at), contract_exits claims (claims_submitted_at), proposals zero-deposit
-- waiver (deposit_waiver_requested_at), special_clauses (submitted_at, one row per
-- revision) and waiver_requests (15-minute OTP).
--
-- Backfill: rows waiting today get GREATEST(created_at, updated_at). updated_at also
-- moves on ordinary edits, so this can only make a request look newer, never older:
-- nothing is expired early because of the backfill. User triggers are switched off
-- during the backfill so updated_at and audit triggers don't fire on it.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS trg_submitted_at ON <each table>;
--   DROP FUNCTION IF EXISTS public.touch_approval_submitted_at();
--   ALTER TABLE <each table> DROP COLUMN IF EXISTS submitted_at;

BEGIN;

-- TG_ARGV[0]: the status column. TG_ARGV[1]: comma-separated waiting values.
-- TG_ARGV[2] (optional): a column that must be NULL for the row to count as waiting.
CREATE OR REPLACE FUNCTION public.touch_approval_submitted_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  col      text   := TG_ARGV[0];
  vals     text[] := string_to_array(TG_ARGV[1], ',');
  nullcol  text   := CASE WHEN TG_NARGS > 2 THEN TG_ARGV[2] END;
  j        jsonb;
  new_key  text;
  old_key  text;
BEGIN
  j := to_jsonb(NEW);
  new_key := j ->> col;
  IF new_key IS NULL OR NOT (new_key = ANY (vals)) OR (nullcol IS NOT NULL AND j ->> nullcol IS NOT NULL) THEN
    new_key := NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    j := to_jsonb(OLD);
    old_key := j ->> col;
    IF old_key IS NULL OR NOT (old_key = ANY (vals)) OR (nullcol IS NOT NULL AND j ->> nullcol IS NOT NULL) THEN
      old_key := NULL;
    END IF;
  END IF;

  IF new_key IS NOT NULL AND new_key IS DISTINCT FROM old_key THEN
    NEW.submitted_at := now();
  END IF;
  RETURN NEW;
END;
$$;

-- table, status column, waiting values, must-be-null column
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('vendor_bills',                'approval_status',         'pending',                      NULL),
      ('purchase_requests',           'status',                  'submitted',                    NULL),
      ('purchase_orders',             'advance_approval_status', 'pending_review',               NULL),
      ('stock_transfers',             'status',                  'pending_approval',             NULL),
      ('electricity_bills',           'status',                  'draft',                        'rejected_at'),
      ('employee_leave_requests',     'status',                  'pending',                      NULL),
      ('petty_cash_requests',         'status',                  'pending',                      NULL),
      ('petty_cash_entries',          'status',                  'pending_manager,pending_admin', NULL),
      ('refund_requests',             'status',                  'pending_approval',             NULL),
      ('proposal_deposit_refunds',    'status',                  'pending_approval',             NULL),
      ('exit_settlements',            'status',                  'pending_approval',             NULL),
      ('deposit_adjustments',         'status',                  'pending_approval',             NULL),
      ('contract_billing_moratoriums','status',                  'pending',                      NULL),
      ('contract_addenda',            'status',                  'pending_approval',             NULL),
      ('lease_payments',              'status',                  'pending,on_hold',              NULL)
    ) AS t(tbl, col, vals, nullcol)
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS submitted_at timestamptz', r.tbl);

    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', r.tbl);
    EXECUTE format(
      'UPDATE public.%1$I SET submitted_at = GREATEST(created_at, updated_at)
        WHERE submitted_at IS NULL AND %2$I::text = ANY (string_to_array(%3$L, %4$L))%5$s',
      r.tbl, r.col, r.vals, ',',
      CASE WHEN r.nullcol IS NULL THEN '' ELSE format(' AND %I IS NULL', r.nullcol) END
    );
    EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', r.tbl);

    EXECUTE format('DROP TRIGGER IF EXISTS trg_submitted_at ON public.%I', r.tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_submitted_at BEFORE INSERT OR UPDATE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.touch_approval_submitted_at(%L, %L%s)',
      r.tbl, r.col, r.vals,
      CASE WHEN r.nullcol IS NULL THEN '' ELSE format(', %L', r.nullcol) END
    );
  END LOOP;
END $$;

COMMIT;
