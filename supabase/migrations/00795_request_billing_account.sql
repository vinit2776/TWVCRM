-- The vendor account a material request is for (a phone number, an internet connection).
-- The purchase order and its invoices inherit it, so account-level pre-approval applies.
ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS billing_account_id UUID REFERENCES vendor_billing_accounts(id);
