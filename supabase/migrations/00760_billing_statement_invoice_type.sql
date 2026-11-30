-- Which invoice type a statement was RAISED under (proforma_first / gst_direct), stamped when it is raised.
-- The aggregator/contract/case setting can change later, so reading the current setting to label an
-- existing invoice can contradict what actually happened (TWV-CASE-0078: GST sent before payment under
-- GST Direct, then the aggregator was switched and the row read "Proforma First").
-- NULL = unknown (raised before this column); the UI falls back to the current setting for those.
-- Rollback: ALTER TABLE billing_statements DROP COLUMN IF EXISTS invoice_type;
ALTER TABLE billing_statements
  ADD COLUMN IF NOT EXISTS invoice_type text
  CHECK (invoice_type IN ('proforma_first', 'gst_direct'));

-- Backfill only from evidence, never from the current setting.
-- 1) The handoff recorded a direct-GST request for this statement -> gst_direct.
UPDATE billing_statements bs
   SET invoice_type = 'gst_direct'
 WHERE bs.invoice_type IS NULL
   AND EXISTS (
     SELECT 1 FROM audit_trail a
      WHERE a.entity_type = 'billing_statement'
        AND a.entity_id = bs.id
        AND a.changes->'handoff_state'->>'new' = 'direct_gst_requested'
   );

-- 2) A proforma was actually sent to the customer -> proforma_first.
UPDATE billing_statements
   SET invoice_type = 'proforma_first'
 WHERE invoice_type IS NULL
   AND proforma_sent_at IS NOT NULL;
