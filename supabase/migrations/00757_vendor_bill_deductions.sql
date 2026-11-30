-- ============================================================
-- Migration 00757: Vendor bill deductions (discounts, credit notes, damage recovery)
-- ============================================================
-- A deduction PERMANENTLY lowers what we owe a vendor on a bill: defective
-- material, damage the vendor caused to our property, or an agreed discount.
-- It is NOT the same as vendor_bills.approved_amount, which is a payment hold
-- (pending delivery, QC hold) and leaves the debt unchanged.
--
--   net payable = vendor_bills.total_amount
--                 - SUM(accepted_amount + accepted_gst) of status 'accepted'
--
-- The uploader or the approver adds a deduction ('claimed'); only the approver
-- decides it ('accepted' with an amount, or 'rejected'). Proof (the vendor's
-- credit note, photos, estimates) lives in vendor_bill_deduction_files.
--
-- This migration adds storage only. Nothing reads it yet: bill totals and
-- payments are unchanged until the follow-up PRs wire it in.
--
-- All writes go through API routes using the service role (they enforce who may
-- add/decide and the lock after the first payment), so the tables expose SELECT
-- only to authenticated users — same shape as the petty-cash ledger.
--
-- Rollback:
--   DROP TABLE IF EXISTS vendor_bill_deduction_files;
--   DROP TABLE IF EXISTS vendor_bill_deductions;

CREATE TABLE IF NOT EXISTS vendor_bill_deductions (
  id                 UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id            UUID          NOT NULL REFERENCES vendor_bills(id) ON DELETE CASCADE,

  kind               TEXT          NOT NULL
                       CHECK (kind IN ('credit_note', 'discount', 'damage_recovery')),
  reason             TEXT          NOT NULL
                       CHECK (reason IN ('defective_material', 'property_damage', 'short_supply', 'rate_correction', 'negotiated_discount', 'other')),
  description        TEXT          NOT NULL CHECK (length(btrim(description)) >= 5),

  -- What was claimed (amount before GST, GST on it).
  claimed_amount     NUMERIC(12,2) NOT NULL CHECK (claimed_amount > 0),
  claimed_gst        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (claimed_gst >= 0),

  status             TEXT          NOT NULL DEFAULT 'claimed'
                       CHECK (status IN ('claimed', 'accepted', 'rejected', 'withdrawn')),

  -- What the approver accepted (may be less than claimed). Only on 'accepted'.
  accepted_amount    NUMERIC(12,2) CHECK (accepted_amount IS NULL OR accepted_amount > 0),
  accepted_gst       NUMERIC(12,2) CHECK (accepted_gst IS NULL OR accepted_gst >= 0),
  decision_note      TEXT,
  decided_by         UUID          REFERENCES users(id),
  decided_at         TIMESTAMPTZ,

  -- The vendor's credit note, once it exists.
  credit_note_number TEXT,
  credit_note_date   DATE,

  added_by           UUID          NOT NULL REFERENCES users(id),
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),

  -- An accepted deduction carries its accepted figures; nothing else does.
  CONSTRAINT vbd_accepted_fields CHECK (
    (status = 'accepted' AND accepted_amount IS NOT NULL AND accepted_gst IS NOT NULL AND decided_by IS NOT NULL)
    OR (status <> 'accepted' AND accepted_amount IS NULL AND accepted_gst IS NULL)
  ),
  -- A damage recovery is not a supply, so it carries no GST.
  CONSTRAINT vbd_recovery_no_gst CHECK (kind <> 'damage_recovery' OR (claimed_gst = 0 AND COALESCE(accepted_gst, 0) = 0))
);

CREATE INDEX IF NOT EXISTS idx_vbd_bill ON vendor_bill_deductions(bill_id);
CREATE INDEX IF NOT EXISTS idx_vbd_open ON vendor_bill_deductions(bill_id) WHERE status = 'claimed';

DROP TRIGGER IF EXISTS update_vendor_bill_deductions_updated_at ON vendor_bill_deductions;
CREATE TRIGGER update_vendor_bill_deductions_updated_at
  BEFORE UPDATE ON vendor_bill_deductions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE vendor_bill_deductions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read vendor bill deductions"
  ON vendor_bill_deductions FOR SELECT
  TO authenticated USING (true);

COMMENT ON TABLE vendor_bill_deductions IS
  'Permanent reductions of what we owe on a vendor bill (credit note, discount, damage recovery). Net payable = bill total - accepted amounts. Distinct from vendor_bills.approved_amount, a payment hold. Writes via service role only.';

-- Proof for a deduction: the vendor's credit note, photos, repair estimates.
CREATE TABLE IF NOT EXISTS vendor_bill_deduction_files (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  deduction_id   UUID        NOT NULL REFERENCES vendor_bill_deductions(id) ON DELETE CASCADE,
  file_url       TEXT        NOT NULL,
  file_name      TEXT        NOT NULL,
  file_role      TEXT        NOT NULL DEFAULT 'proof'
                   CHECK (file_role IN ('credit_note', 'proof')),
  uploaded_by    UUID        NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vbdf_deduction ON vendor_bill_deduction_files(deduction_id);

ALTER TABLE vendor_bill_deduction_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read vendor bill deduction files"
  ON vendor_bill_deduction_files FOR SELECT
  TO authenticated USING (true);

COMMENT ON TABLE vendor_bill_deduction_files IS
  'Proof files for a vendor bill deduction. file_role credit_note = the vendor''s own document (marks the deduction settled). Writes via service role only.';
