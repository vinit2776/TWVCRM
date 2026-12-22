-- A recurring bill rule releases money without manual approval, so only an admin may write one.
-- 00388 let any signed-in user insert or update rules; the admin check lived only in the API.
-- Every app writer (rule routes, approve, un-approve, withdraw) already runs as an admin.

DROP POLICY IF EXISTS "Authenticated users can insert recurring_bill_rules" ON procurement_recurring_bill_rules;
DROP POLICY IF EXISTS "Authenticated users can update recurring_bill_rules" ON procurement_recurring_bill_rules;
DROP POLICY IF EXISTS "Admins can insert recurring_bill_rules" ON procurement_recurring_bill_rules;
DROP POLICY IF EXISTS "Admins can update recurring_bill_rules" ON procurement_recurring_bill_rules;

CREATE POLICY "Admins can insert recurring_bill_rules"
  ON procurement_recurring_bill_rules FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM users WHERE auth_id = auth.uid() AND role = 'admin' AND is_active
  ));

CREATE POLICY "Admins can update recurring_bill_rules"
  ON procurement_recurring_bill_rules FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM users WHERE auth_id = auth.uid() AND role = 'admin' AND is_active
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM users WHERE auth_id = auth.uid() AND role = 'admin' AND is_active
  ));
