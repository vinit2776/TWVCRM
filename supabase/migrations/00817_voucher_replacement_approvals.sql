-- Voucher replacements are approved in the CRM (approval_requests) instead of by an OTP
-- shared with the requester. An approved request can be used for exactly one replacement:
-- consumed_at is the atomic "claim" so it cannot be reused. Existing rows stay NULL.
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_approval_requests_voucher_replacement
  ON approval_requests (entity_id, status)
  WHERE approval_type = 'voucher_replacement';
