-- Door health tracking. The events cron records every reach / miss so the CRM
-- can show "Offline since ..." and email IT once per outage.
-- last_ping_at / last_ping_success already exist (00190) and are now also kept
-- fresh by the cron, not only by the manual Test Connection button.
ALTER TABLE cosec_devices
  ADD COLUMN IF NOT EXISTS offline_since timestamptz,
  ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS offline_alert_sent_at timestamptz;
-- Rollback: ALTER TABLE cosec_devices DROP COLUMN offline_since, DROP COLUMN consecutive_failures,
--           DROP COLUMN last_error, DROP COLUMN offline_alert_sent_at;
