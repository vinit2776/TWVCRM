-- How a case's Leave & License agreement is printed. NULL until someone chooses:
-- it is never preselected, and it must be chosen before a signing copy is made.
-- Rollback: ALTER TABLE cases DROP COLUMN agreement_print_format;
ALTER TABLE cases
  ADD COLUMN IF NOT EXISTS agreement_print_format text
  CHECK (agreement_print_format IN ('a4', 'stamp', 'estamp'));
