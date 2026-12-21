-- Opening a door from the CRM: who is allowed, and a permanent record of every open.
--
-- door_open_grants: floor managers may open doors only at locations an admin ticked for them.
--   Admin, IT manager and IT technician open doors at every location by role, so they need no rows.
-- door_open_log: one row per attempt (opened or failed) with the reason. Append only: a trigger
--   refuses UPDATE and DELETE. It holds plain copies of names and ids (no foreign keys) so the record
--   stays readable after a door, location or person is removed.
--
-- Rollback: DROP TABLE door_open_log; DROP TABLE door_open_grants; DROP FUNCTION door_open_log_immutable();

CREATE TABLE door_open_grants (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  granted_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, location_id)
);

ALTER TABLE door_open_grants ENABLE ROW LEVEL SECURITY;
CREATE POLICY "authenticated read door_open_grants"
  ON door_open_grants FOR SELECT TO authenticated USING (true);

CREATE TABLE door_open_log (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        uuid NOT NULL,
  device_label     text NOT NULL,
  location_id      uuid,
  location_name    text,
  opened_by        uuid,
  opened_by_name   text NOT NULL,
  opened_by_role   text,
  reason_code      text NOT NULL CHECK (reason_code IN (
                     'visitor', 'member_forgot', 'staff_locked_out', 'delivery',
                     'housekeeping', 'emergency', 'other')),
  note             text,
  result           text NOT NULL CHECK (result IN ('opened', 'failed')),
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT door_open_log_other_needs_note CHECK (reason_code <> 'other' OR length(btrim(coalesce(note, ''))) >= 3)
);

CREATE INDEX idx_door_open_log_created ON door_open_log (created_at DESC);
CREATE INDEX idx_door_open_log_device ON door_open_log (device_id, created_at DESC);
CREATE INDEX idx_door_open_log_location ON door_open_log (location_id, created_at DESC);

CREATE FUNCTION door_open_log_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'door_open_log is append only';
END;
$$;

CREATE TRIGGER door_open_log_no_change
  BEFORE UPDATE OR DELETE ON door_open_log
  FOR EACH ROW EXECUTE FUNCTION door_open_log_immutable();

ALTER TABLE door_open_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "authenticated read door_open_log"
  ON door_open_log FOR SELECT TO authenticated USING (true);
