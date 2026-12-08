-- One live invoice per Virtual Office case. The application checks first; this
-- closes the gap between two requests arriving together.
-- Before applying, this must return no rows:
--   SELECT case_id, count(*) FROM billing_statements
--   WHERE statement_type = 'vo_case' AND voided_at IS NULL
--   GROUP BY case_id HAVING count(*) > 1;
-- Rollback: DROP INDEX uniq_live_vo_case_statement;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_live_vo_case_statement
  ON billing_statements (case_id)
  WHERE statement_type = 'vo_case' AND voided_at IS NULL;
