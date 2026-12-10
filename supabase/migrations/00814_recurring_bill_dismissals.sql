-- Vendor + account groups an admin marked "Not recurring", so "Looks recurring" stops
-- suggesting them. Written by the service role only, after an admin check in the API.
CREATE TABLE IF NOT EXISTS procurement_recurring_dismissals (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id    uuid        NOT NULL REFERENCES procurement_vendors(id) ON DELETE CASCADE,
  account_id   uuid        REFERENCES vendor_billing_accounts(id) ON DELETE CASCADE,
  dismissed_by uuid        REFERENCES users(id) ON DELETE SET NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (vendor_id, account_id)
);

ALTER TABLE procurement_recurring_dismissals ENABLE ROW LEVEL SECURITY;

CREATE POLICY procurement_recurring_dismissals_select ON procurement_recurring_dismissals
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM users WHERE auth_id = auth.uid() AND role = 'admin'));

-- Rollback:
--   DROP TABLE IF EXISTS procurement_recurring_dismissals;
