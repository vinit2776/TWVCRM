-- Link a staff record (employees) to a CRM login (users), and track why a
-- door-device user was suspended so reactivation only undoes what the CRM did.
--
-- employees.crm_user_id: optional. A CRM user can be linked to at most one
-- employee. Unlinking or deleting the CRM user clears it; the employee and
-- their device access are untouched.
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS crm_user_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL;

-- cosec_access_users.blocked_reason: 'crm_user_inactive' when the CRM suspended
-- access because the linked user was deactivated. NULL for any other block
-- (manual block-user, expiry), which reactivation must never undo.
-- cosec_access_users.suspend_pending_at: a CRM suspension is wanted but the
-- device could not be reached; the 15-minute events cron retries until it works.
ALTER TABLE cosec_access_users
  ADD COLUMN IF NOT EXISTS blocked_reason text CHECK (blocked_reason IN ('crm_user_inactive')),
  ADD COLUMN IF NOT EXISTS suspend_pending_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_cau_suspend_pending
  ON cosec_access_users (suspend_pending_at) WHERE suspend_pending_at IS NOT NULL;

-- Rollback:
--   DROP INDEX IF EXISTS idx_cau_suspend_pending;
--   ALTER TABLE cosec_access_users DROP COLUMN suspend_pending_at, DROP COLUMN blocked_reason;
--   ALTER TABLE employees DROP COLUMN crm_user_id;
