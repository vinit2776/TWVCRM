-- Remembers which waiting approvals we have already pushed to which approver,
-- so the every-10-minutes alert job tells someone about a new request once
-- and never repeats it. Written by the service role only.
CREATE TABLE IF NOT EXISTS approval_alert_log (
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id    text        NOT NULL,
  alerted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_approval_alert_log_alerted_at ON approval_alert_log (alerted_at);

ALTER TABLE approval_alert_log ENABLE ROW LEVEL SECURITY;

-- A person can see their own rows; nobody writes through the user client.
CREATE POLICY approval_alert_log_select_own ON approval_alert_log
  FOR SELECT TO authenticated
  USING (user_id IN (SELECT id FROM users WHERE auth_id = auth.uid()));

-- Rollback:
--   DROP TABLE IF EXISTS approval_alert_log;
