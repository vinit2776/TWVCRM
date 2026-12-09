-- Reference documents attached to a case's invoice, kept with the other
-- invoice attachments. A row belongs either to a statement (reimbursements, as
-- before) or to a case. The name stays to avoid a rename.
-- Writes happen only through the service role, so the open write policies go.
-- Rollback: DELETE FROM reimbursement_supporting_documents WHERE billing_statement_id IS NULL;
--   ALTER TABLE reimbursement_supporting_documents DROP CONSTRAINT supporting_doc_one_owner,
--     ALTER COLUMN billing_statement_id SET NOT NULL,
--     DROP COLUMN case_id, DROP COLUMN sort_order, DROP COLUMN file_size;
--   and recreate the three write policies from 00408.
ALTER TABLE reimbursement_supporting_documents
  ADD COLUMN IF NOT EXISTS case_id UUID REFERENCES cases(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS file_size INTEGER,
  ALTER COLUMN billing_statement_id DROP NOT NULL;

ALTER TABLE reimbursement_supporting_documents
  ADD CONSTRAINT supporting_doc_one_owner CHECK ((billing_statement_id IS NULL) <> (case_id IS NULL));

CREATE INDEX IF NOT EXISTS idx_supporting_docs_case ON reimbursement_supporting_documents (case_id) WHERE case_id IS NOT NULL;

DROP POLICY IF EXISTS "Authenticated users can insert reimbursement_supporting_documents" ON reimbursement_supporting_documents;
DROP POLICY IF EXISTS "Authenticated users can update reimbursement_supporting_documents" ON reimbursement_supporting_documents;
DROP POLICY IF EXISTS "Authenticated users can delete reimbursement_supporting_documents" ON reimbursement_supporting_documents;
