-- Staff enrollment: one request per staff member, with a target row per door
-- device. The target rows are the visible state and the retry queue; the
-- per-device user itself stays in cosec_access_users (provisioned, card and
-- fingerprint timestamps), so there is no second copy of that status.
--
-- Written only by server routes (service role). Signed-in users can read.

CREATE TABLE staff_enrollments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  access_profile_id uuid REFERENCES employee_access_profiles(id),
  valid_until       date,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  notes             text,
  pushed_at         timestamptz,   -- first time "push to devices" was requested
  cancelled_at      timestamptz,   -- only possible before the first push
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- One live enrollment per staff member.
CREATE UNIQUE INDEX uq_staff_enrollments_live
  ON staff_enrollments (employee_id) WHERE cancelled_at IS NULL;

CREATE TABLE staff_enrollment_targets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id    uuid NOT NULL REFERENCES staff_enrollments(id) ON DELETE CASCADE,
  device_id        uuid NOT NULL REFERENCES cosec_devices(id) ON DELETE CASCADE,
  state            text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  last_attempt_at  timestamptz,
  done_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, device_id)
);

CREATE INDEX idx_staff_enrollment_targets_open
  ON staff_enrollment_targets (state) WHERE state <> 'done';

CREATE TABLE staff_enrollment_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id  uuid NOT NULL REFERENCES staff_enrollments(id) ON DELETE CASCADE,
  device_id      uuid REFERENCES cosec_devices(id) ON DELETE SET NULL,
  kind           text NOT NULL,
  detail         text,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_staff_enrollment_events_enrollment
  ON staff_enrollment_events (enrollment_id, created_at DESC);

ALTER TABLE staff_enrollments        ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_enrollment_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_enrollment_events  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "authenticated read staff_enrollments"
  ON staff_enrollments FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated read staff_enrollment_targets"
  ON staff_enrollment_targets FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated read staff_enrollment_events"
  ON staff_enrollment_events FOR SELECT TO authenticated USING (true);

-- Rollback:
--   DROP TABLE staff_enrollment_events, staff_enrollment_targets, staff_enrollments;
