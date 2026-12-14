-- AMC breakdowns: record whether the contract covers a breakdown, and the vendor's report on it.
-- A breakdown never counts as the scheduled service visit and never releases a cycle payment;
-- an uncovered one is billed separately (repair bill, a later change).
--
-- Rollback: ALTER TABLE amc_service_events DROP COLUMN cover_status, DROP COLUMN parts_replaced,
--   DROP COLUMN not_covered_reason, DROP COLUMN attended_on, DROP COLUMN cover_decided_by,
--   DROP COLUMN cover_decided_at;

ALTER TABLE amc_service_events
  ADD COLUMN IF NOT EXISTS cover_status TEXT
    CONSTRAINT amc_service_events_cover_check CHECK (cover_status IN ('covered', 'unsure', 'not_covered')),
  ADD COLUMN IF NOT EXISTS parts_replaced BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS not_covered_reason TEXT,
  ADD COLUMN IF NOT EXISTS attended_on DATE,
  ADD COLUMN IF NOT EXISTS cover_decided_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cover_decided_at TIMESTAMPTZ;

-- Breakdowns logged before this change were all treated as covered calls. Without this they
-- would all show as "waiting for the vendor's report".
UPDATE amc_service_events SET cover_status = 'covered'
WHERE event_type = 'breakdown' AND cover_status IS NULL;
