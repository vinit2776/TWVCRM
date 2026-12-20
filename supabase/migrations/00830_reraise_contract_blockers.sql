-- 00830: let a rejected billing moratorium be asked for again.
--
-- 00310 made (contract_id, moratorium_month) unique across every status, so
-- once a month was rejected nobody could request that month again (the POST
-- route only checks pending/approved, and the insert then failed). Only one
-- live request per month matters: keep that, and let rejected rows stay as
-- history beside a fresh request.
--
-- Rollback (only safe while no month has both a rejected and a newer row):
--   DROP INDEX IF EXISTS contract_billing_moratoriums_live_month_uniq;
--   ALTER TABLE contract_billing_moratoriums
--     ADD CONSTRAINT contract_billing_moratoriums_contract_id_moratorium_month_key
--     UNIQUE (contract_id, moratorium_month);

DO $$
DECLARE
  c text;
BEGIN
  -- Find the table-level unique constraint on exactly these two columns,
  -- whatever it was named.
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.contract_billing_moratoriums'::regclass
      AND con.contype = 'u'
      AND (
        SELECT array_agg(att.attname::text ORDER BY att.attname)
        FROM unnest(con.conkey) AS k(attnum)
        JOIN pg_attribute att
          ON att.attrelid = con.conrelid AND att.attnum = k.attnum
      ) = ARRAY['contract_id', 'moratorium_month']
  LOOP
    EXECUTE format('ALTER TABLE public.contract_billing_moratoriums DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS contract_billing_moratoriums_live_month_uniq
  ON public.contract_billing_moratoriums (contract_id, moratorium_month)
  WHERE status IN ('pending', 'approved');
