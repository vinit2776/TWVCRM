-- Two-party signature state for case agreements.
-- Stamping with the company seal used to mark an agreement "executed" before
-- the customer had signed. Signature state is now two separate facts: the
-- company stamp (company_stamped_*) and the customer's signed copy
-- (customer_signed_*). An agreement is executed only when both exist
-- (or the e-sign provider reports COMPLETED).
-- Additive only. Rollback: drop the five columns.

ALTER TABLE case_agreements
  ADD COLUMN IF NOT EXISTS company_stamped_at timestamptz,
  ADD COLUMN IF NOT EXISTS company_stamped_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS customer_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS customer_signed_by_upload uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS customer_signed_document_id uuid REFERENCES documents(id);

-- Backfill (rows are never rewritten to a different status).
UPDATE case_agreements
SET company_stamped_at = COALESCE(signed_at, updated_at)
WHERE stamp_reference IS NOT NULL AND company_stamped_at IS NULL;

-- Customer signature: e-sign completed, or a signed copy was uploaded by hand.
UPDATE case_agreements a
SET customer_signed_at = COALESCE(a.signed_at, a.updated_at)
WHERE a.customer_signed_at IS NULL
  AND a.status = 'executed'
  AND (
    a.leegality_status = 'COMPLETED'
    OR EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id IN (a.generated_document_id, a.signed_document_id)
        AND d.file_path LIKE '%/manual-signed-%'
    )
  );
