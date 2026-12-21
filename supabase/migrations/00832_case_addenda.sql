-- Case addenda: a written change to a Virtual Office case's signed agreements.
-- Purpose today: change of name (the same party renamed, or a different party, for
-- example a partnership converted to a company, taking over). Drafted from a
-- template, edited, approved, signed on paper by the customer, stamped and sealed
-- by TWV, then applied to the case's client details. Every text revision is kept.
-- The start date, end date, tenure and everything already paid are not touched.
--
-- It mirrors contract_addenda (00753) for coworking contracts. Differences:
--   * attached to a case, not a contract;
--   * carries a name change fee (default Rs 1,000 + GST, editable) raised as an
--     ordinary ad-hoc proforma invoice on the case (fee_invoice_id), so the payment
--     link, Report paid and accounts confirmation follow the usual path;
--   * Apply is held until accounts has confirmed the fee, it is waived, or an admin
--     overrides with a reason.
--
-- case_addenda.status:
--   draft -> pending_approval -> (changes_requested -> pending_approval)
--   -> approved -> signed (customer's signed copy uploaded)
--   -> sealed (TWV stamp on it) -> applied (case client details updated)
--   withdrawn at any point before sealed.
--
-- Rollback (nothing else depends on these):
--   DROP TABLE IF EXISTS case_addendum_revisions;
--   DROP TABLE IF EXISTS case_addenda;

CREATE TABLE IF NOT EXISTS case_addenda (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  addendum_number INT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('change_of_name')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft', 'pending_approval', 'changes_requested', 'approved', 'signed', 'sealed', 'applied', 'withdrawn')),
  params JSONB NOT NULL DEFAULT '{}'::jsonb,   -- the answers the draft was built from
  reason TEXT NOT NULL,                        -- internal; never printed
  current_text TEXT NOT NULL,                  -- the wording that prints
  revision INT NOT NULL DEFAULT 1,
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  signed_document_id UUID REFERENCES documents(id),
  sealed_document_id UUID REFERENCES documents(id),
  stamp_reference TEXT,
  -- Name change fee. Amount is what the invoice is raised for, before GST.
  fee_amount NUMERIC(12, 2) NOT NULL DEFAULT 1000 CHECK (fee_amount >= 0),
  fee_invoice_id UUID REFERENCES proforma_invoices(id),
  fee_waived_by UUID REFERENCES users(id),
  fee_waived_at TIMESTAMPTZ,
  fee_waive_reason TEXT,
  -- Admin let Apply go ahead before the fee was confirmed.
  fee_override_by UUID REFERENCES users(id),
  fee_override_at TIMESTAMPTZ,
  fee_override_reason TEXT,
  -- The case's client details as they were just before Apply, for the history.
  applied_before JSONB,
  applied_by UUID REFERENCES users(id),
  applied_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (case_id, addendum_number)
);

CREATE INDEX IF NOT EXISTS case_addenda_case_idx ON case_addenda (case_id, addendum_number);
CREATE INDEX IF NOT EXISTS case_addenda_pending_idx ON case_addenda (status) WHERE status = 'pending_approval';
CREATE INDEX IF NOT EXISTS case_addenda_fee_invoice_idx ON case_addenda (fee_invoice_id) WHERE fee_invoice_id IS NOT NULL;

ALTER TABLE case_addenda ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "case_addenda_select" ON case_addenda;
CREATE POLICY "case_addenda_select" ON case_addenda
  FOR SELECT TO authenticated USING (true);

CREATE TABLE IF NOT EXISTS case_addendum_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  addendum_id UUID NOT NULL REFERENCES case_addenda(id) ON DELETE CASCADE,
  revision INT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('template', 'edit')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (addendum_id, revision)
);

ALTER TABLE case_addendum_revisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "case_addendum_revisions_select" ON case_addendum_revisions;
CREATE POLICY "case_addendum_revisions_select" ON case_addendum_revisions
  FOR SELECT TO authenticated USING (true);
