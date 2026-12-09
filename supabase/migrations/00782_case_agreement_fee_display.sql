-- Whether a case's Leave & License agreement shows the licence fee as an amount
-- or by invoice number and date. NULL means amount, which is what agreements
-- have always printed.
-- Rollback: ALTER TABLE cases DROP COLUMN agreement_fee_display;
ALTER TABLE cases
  ADD COLUMN IF NOT EXISTS agreement_fee_display text
  CHECK (agreement_fee_display IN ('amount', 'invoice'));
