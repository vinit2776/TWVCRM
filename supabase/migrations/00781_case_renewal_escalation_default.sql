-- A Virtual Office renewal is priced at the current fee plus 5% (owner, 2026-12-07),
-- so new cases start at 5. Existing cases keep their value: a 0 may be intentional.
-- Rollback: ALTER TABLE cases ALTER COLUMN renewal_escalation_percentage SET DEFAULT 0;
ALTER TABLE cases ALTER COLUMN renewal_escalation_percentage SET DEFAULT 5;
