-- Landlord rent payments can be cancelled ("dismissed for good").
--
-- An admin cancels a pending or on-hold month with a reason (approval expiry
-- will do the same after 14 days). The cancelled row stays as history, and the
-- month can be added again as a fresh row from the lease page's
-- "Add Payment Entry". The old table-level UNIQUE (lease_id, payment_month)
-- would refuse that re-add, so it becomes a partial unique index that ignores
-- cancelled rows: at most one live row per lease per month, any number of
-- cancelled ones.
--
-- Rollback (only safe while no row is cancelled and no month has two rows):
--   DROP INDEX IF EXISTS lease_payments_lease_month_live_key;
--   ALTER TABLE lease_payments ADD CONSTRAINT lease_payments_lease_id_payment_month_key
--     UNIQUE (lease_id, payment_month);
--   ALTER TABLE lease_payments DROP CONSTRAINT lease_payments_status_check;
--   ALTER TABLE lease_payments ADD CONSTRAINT lease_payments_status_check
--     CHECK (status IN ('pending','approved','paid','overdue','on_hold','disputed'));
--   ALTER TABLE lease_payments DROP COLUMN cancelled_reason,
--     DROP COLUMN cancelled_by, DROP COLUMN cancelled_at;

ALTER TABLE lease_payments DROP CONSTRAINT IF EXISTS lease_payments_status_check;
ALTER TABLE lease_payments ADD CONSTRAINT lease_payments_status_check
  CHECK (status IN ('pending','approved','paid','overdue','on_hold','disputed','cancelled'));

ALTER TABLE lease_payments
  ADD COLUMN IF NOT EXISTS cancelled_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_by     UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancelled_at     TIMESTAMPTZ;

ALTER TABLE lease_payments DROP CONSTRAINT IF EXISTS lease_payments_lease_id_payment_month_key;
CREATE UNIQUE INDEX IF NOT EXISTS lease_payments_lease_month_live_key
  ON lease_payments (lease_id, payment_month)
  WHERE status <> 'cancelled';
