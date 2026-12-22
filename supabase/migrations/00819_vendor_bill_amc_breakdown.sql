-- A repair bill: the vendor's separate bill for a breakdown the AMC does not cover.
-- It is a standalone bill (no po_id), so none of the contract's cycle billing, cycle cap or
-- per-cycle ceiling applies to it. This column is the only link back to the breakdown.
--
-- Rollback: DROP INDEX idx_vendor_bills_amc_event; ALTER TABLE vendor_bills DROP COLUMN amc_event_id;

ALTER TABLE vendor_bills
  ADD COLUMN IF NOT EXISTS amc_event_id UUID REFERENCES amc_service_events(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_vendor_bills_amc_event
  ON vendor_bills(amc_event_id)
  WHERE amc_event_id IS NOT NULL;
