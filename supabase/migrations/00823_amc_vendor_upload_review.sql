-- AMC: files a vendor uploads through the asset QR page were saved and shown nowhere. Staff now
-- check each one: accept it as the visit's report, or reject it.
--
-- Every vendor upload already stored starts as pending, so none is lost; staff clear the old
-- ones with Reject.
--
-- Rollback: ALTER TABLE amc_event_attachments DROP COLUMN review_status, DROP COLUMN reviewed_by,
--   DROP COLUMN reviewed_at, DROP COLUMN review_note;

ALTER TABLE amc_event_attachments
  ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'pending'
    CONSTRAINT amc_event_attachments_review_check CHECK (review_status IN ('pending', 'accepted', 'rejected')),
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_note TEXT;

-- Files staff attach to a visit themselves are not vendor uploads to check.
UPDATE amc_event_attachments SET review_status = 'accepted'
WHERE uploaded_by_vendor = false AND review_status = 'pending';

CREATE INDEX IF NOT EXISTS idx_amc_event_attachments_pending
  ON amc_event_attachments(created_at) WHERE uploaded_by_vendor = true AND review_status = 'pending';
