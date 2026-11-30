-- NOC service, part 3 (stamp, seal and issue): the issued certificate, its stamp reference and the code anyone can
-- check on the public verification page. Plan: docs/plans/noc-service.md. Dark behind app_settings.noc_service_enabled.
--
-- Rollback (nothing else depends on these):
--   ALTER TABLE noc_requests DROP COLUMN IF EXISTS issued_at, DROP COLUMN IF EXISTS issued_by,
--     DROP COLUMN IF EXISTS stamp_reference, DROP COLUMN IF EXISTS issued_document_id,
--     DROP COLUMN IF EXISTS verify_code, DROP COLUMN IF EXISTS issued_sent_at;

ALTER TABLE noc_requests
  ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS issued_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS stamp_reference TEXT,
  ADD COLUMN IF NOT EXISTS issued_document_id UUID REFERENCES documents(id),
  ADD COLUMN IF NOT EXISTS verify_code TEXT,
  ADD COLUMN IF NOT EXISTS issued_sent_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS noc_requests_verify_code_key ON noc_requests (verify_code) WHERE verify_code IS NOT NULL;
