-- Partners, directors, trustees and other people behind a Virtual Office case.
-- Each person's identity documents are checked against their name and PAN.
-- Only the last four digits of an Aadhaar number are ever stored.

CREATE TABLE IF NOT EXISTS case_people (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  full_name      TEXT NOT NULL CHECK (length(btrim(full_name)) > 0),
  pan            TEXT,
  aadhaar_last4  TEXT CHECK (aadhaar_last4 IS NULL OR aadhaar_last4 ~ '^[0-9]{4}$'),
  is_signatory   BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_case_people_case ON case_people(case_id);

ALTER TABLE case_people ENABLE ROW LEVEL SECURITY;

-- Personal identifiers: readable only by the roles that work the case. Writes go
-- through the API with the service role, so no write policy is defined.
DROP POLICY IF EXISTS "Case team can read case_people" ON case_people;
CREATE POLICY "Case team can read case_people" ON case_people
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM users
    WHERE auth_id = auth.uid()
      AND role IN ('admin', 'manager', 'sales_rep', 'coordinator', 'office_admin')
  ));

-- Rollback: DROP TABLE case_people;
