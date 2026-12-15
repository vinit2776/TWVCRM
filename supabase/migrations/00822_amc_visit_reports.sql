-- AMC: one upload records the visit and its report. A billing cycle with several visits only
-- unlocks its invoice once every visit due in it has a report; an admin or manager can unlock
-- early and must say why.
--
-- amc_service_events.service_report_id: the cycle report this visit's file counted towards
--   (null until the cycle is unlocked).
-- po_service_reports.unlock_override_reason: set when the cycle was unlocked without all its
--   visit reports.
--
-- Rollback: ALTER TABLE amc_service_events DROP COLUMN service_report_id;
--           ALTER TABLE po_service_reports DROP COLUMN unlock_override_reason;

ALTER TABLE amc_service_events
  ADD COLUMN IF NOT EXISTS service_report_id UUID REFERENCES po_service_reports(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_amc_service_events_report
  ON amc_service_events(service_report_id) WHERE service_report_id IS NOT NULL;

ALTER TABLE po_service_reports
  ADD COLUMN IF NOT EXISTS unlock_override_reason TEXT;
