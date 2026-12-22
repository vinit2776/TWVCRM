-- Pins keep an approval from lapsing under the coming 14-day expiry.
--
-- One row per pinned item, keyed by the approvals list's kind (e.g. 'vendor_bill',
-- 'rent_payment') and the item's own id. There is no foreign key on item_id because
-- the items live in fifteen different tables. Writes go through /api/approvals/pins
-- with the service role (it checks who may pin), so authenticated users only read.
--
-- Nothing reads this to change a request yet: expiry itself ships later behind
-- app_settings.approval_expiry_enabled.
--
-- Rollback: DROP TABLE approval_pins;

CREATE TABLE approval_pins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  item_id     uuid NOT NULL,
  pinned_by   uuid NOT NULL REFERENCES users(id),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, item_id)
);

ALTER TABLE approval_pins ENABLE ROW LEVEL SECURITY;
CREATE POLICY "authenticated read approval_pins"
  ON approval_pins FOR SELECT TO authenticated USING (true);
