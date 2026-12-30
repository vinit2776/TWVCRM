-- What a payment call raised: the task for a service problem, or the queries
-- on the disputed invoices.
--
-- Needed because a virtual office or aggregator customer has no contract, so a
-- task about them cannot be traced back through facility_issues.contract_id.
-- The call row already carries the customer.
--
-- The API sets these once, with the service role, right after the call is saved.
-- Existing policies are unchanged.
--
-- Rollback: ALTER TABLE collection_calls DROP COLUMN issue_id, DROP COLUMN query_ids;

ALTER TABLE collection_calls
  ADD COLUMN IF NOT EXISTS issue_id uuid REFERENCES facility_issues(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS query_ids uuid[] NOT NULL DEFAULT '{}';
