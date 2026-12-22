-- Terms such as "11 months 29 days": whole months stay in tenure_months, the
-- extra days live here. Additive; existing cases get 0 and their end dates are
-- not rewritten. Rollback: ALTER TABLE cases DROP COLUMN tenure_extra_days;
ALTER TABLE cases
  ADD COLUMN IF NOT EXISTS tenure_extra_days smallint NOT NULL DEFAULT 0
  CHECK (tenure_extra_days BETWEEN 0 AND 30);
