-- Account-level pre-approval: a vendor can bill several accounts (mobile numbers, broadband
-- connections), and each is pre-approved on its own. A vendor with no accounts behaves as before.

CREATE TABLE IF NOT EXISTS vendor_billing_accounts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id       UUID NOT NULL REFERENCES procurement_vendors(id),
  account_number  TEXT NOT NULL,
  -- account_number reduced to upper-case letters and digits, for matching against the invoice.
  account_key     TEXT NOT NULL CHECK (length(account_key) >= 4),
  label           TEXT NOT NULL,
  created_by      UUID NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (vendor_id, account_key)
);

ALTER TABLE vendor_billing_accounts ENABLE ROW LEVEL SECURITY;

-- Reads only. Writes go through the API (service role), which checks the user's role.
CREATE POLICY "Authenticated users can read vendor_billing_accounts"
  ON vendor_billing_accounts FOR SELECT USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.vendor_billing_accounts TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.vendor_billing_accounts TO service_role;

ALTER TABLE procurement_recurring_bill_rules
  ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES vendor_billing_accounts(id);

-- One active vendor-wide rule per vendor, and one active rule per account.
DROP INDEX IF EXISTS uq_recurring_bill_rules_active_vendor;
CREATE UNIQUE INDEX IF NOT EXISTS uq_recurring_bill_rules_active_vendor
  ON procurement_recurring_bill_rules(vendor_id)
  WHERE status = 'active' AND account_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_recurring_bill_rules_active_account
  ON procurement_recurring_bill_rules(account_id)
  WHERE status = 'active' AND account_id IS NOT NULL;

ALTER TABLE vendor_bills
  ADD COLUMN IF NOT EXISTS billing_account_id UUID REFERENCES vendor_billing_accounts(id);

CREATE INDEX IF NOT EXISTS idx_vendor_bills_billing_account
  ON vendor_bills(billing_account_id) WHERE billing_account_id IS NOT NULL;
