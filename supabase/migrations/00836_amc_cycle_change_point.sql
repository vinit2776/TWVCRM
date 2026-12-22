-- A running AMC can change its payment cycle part-way. The first `cycle_split_after` cycles keep the
-- old cycle and cost; every cycle after them follows billing_cycle / unit_cost_per_cycle.
-- All three are null on every existing contract, so nothing existing moves.
-- Rollback: ALTER TABLE purchase_orders DROP COLUMN cycle_split_after, DROP COLUMN previous_billing_cycle,
--           DROP COLUMN previous_unit_cost_per_cycle;  (only safe while no contract has been changed)

ALTER TABLE purchase_orders
  ADD COLUMN IF NOT EXISTS cycle_split_after INTEGER,
  ADD COLUMN IF NOT EXISTS previous_billing_cycle TEXT,
  ADD COLUMN IF NOT EXISTS previous_unit_cost_per_cycle DECIMAL(12,2);

ALTER TABLE purchase_orders
  DROP CONSTRAINT IF EXISTS purchase_orders_cycle_split_check;
ALTER TABLE purchase_orders
  ADD CONSTRAINT purchase_orders_cycle_split_check CHECK (
    (cycle_split_after IS NULL AND previous_billing_cycle IS NULL AND previous_unit_cost_per_cycle IS NULL)
    OR (cycle_split_after >= 1
        AND previous_billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly')
        AND previous_unit_cost_per_cycle IS NOT NULL)
  );

COMMENT ON COLUMN purchase_orders.cycle_split_after IS 'Cycles that kept the previous payment cycle after a mid-contract change; null when never changed.';
