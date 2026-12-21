-- Withdraw a proposal: the offer stands cancelled, its payment links are
-- cancelled, and it can never be revived (a new proposal is made instead).
-- Money already received is not a blocker; it is recorded here as owed back
-- so accounts can refund it.
--
-- proposals already has RLS enabled; no new table, so no new policy.
--
-- Rollback (an enum value can't be dropped; rows using it must be moved first):
--   UPDATE proposals SET status = 'rejected' WHERE status = 'withdrawn';
--   ALTER TABLE proposals DROP COLUMN IF EXISTS withdrawn_at, DROP COLUMN IF EXISTS withdrawn_by,
--     DROP COLUMN IF EXISTS withdrawal_reason, DROP COLUMN IF EXISTS withdrawn_refund_due;
--   (the unused enum value can stay)

ALTER TYPE proposal_status ADD VALUE IF NOT EXISTS 'withdrawn';

ALTER TABLE proposals
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz,
  ADD COLUMN IF NOT EXISTS withdrawn_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS withdrawal_reason text,
  ADD COLUMN IF NOT EXISTS withdrawn_refund_due numeric(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN proposals.withdrawn_at IS 'When the proposal was withdrawn. A withdrawn proposal is final.';
COMMENT ON COLUMN proposals.withdrawal_reason IS 'Why it was withdrawn, as typed by the person who withdrew it.';
COMMENT ON COLUMN proposals.withdrawn_refund_due IS 'Money already received when it was withdrawn, owed back to the customer.';

-- What a receivable reminder email said, so staff can see from Receivables
-- exactly what the customer got. Older rows keep only who/when/where.
-- Rollback: ALTER TABLE receivable_reminder_sends DROP COLUMN IF EXISTS subject,
--   DROP COLUMN IF EXISTS body, DROP COLUMN IF EXISTS cc;
ALTER TABLE receivable_reminder_sends
  ADD COLUMN IF NOT EXISTS subject text,
  ADD COLUMN IF NOT EXISTS body text,
  ADD COLUMN IF NOT EXISTS cc text[];
