-- A block/unblock the door has not received yet (it was offline). The events cron
-- retries it once the door answers. NULL = the door and the CRM agree.
ALTER TABLE cosec_access_users
  ADD COLUMN IF NOT EXISTS device_sync_pending_at timestamptz,
  ADD COLUMN IF NOT EXISTS device_sync_active boolean;
CREATE INDEX IF NOT EXISTS idx_cosec_access_users_sync_pending
  ON cosec_access_users (device_sync_pending_at) WHERE device_sync_pending_at IS NOT NULL;
-- Rollback: DROP INDEX idx_cosec_access_users_sync_pending;
--           ALTER TABLE cosec_access_users DROP COLUMN device_sync_pending_at, DROP COLUMN device_sync_active;
