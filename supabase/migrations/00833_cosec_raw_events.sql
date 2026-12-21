-- Permanent copy of every event a COSEC door reports, exactly as the door sent it.
-- Until now only granted / denied events were kept (in access_logs), so door-open, tamper,
-- alarm, restart and unknown-user events were lost, and nothing survived a dead controller.
--
-- epoch counts how many times a door restarted its event numbering (factory reset, firmware
-- upgrade). The same sequence number in a new epoch is a different event, so it is part of the key.
-- The archive cursor starts at zero for every door, so each door's existing history is
-- back-filled automatically (a few hundred events per 5-minute run) as long as the door is reachable.
--
-- Rollback: DROP TABLE cosec_raw_events;
--   ALTER TABLE cosec_devices DROP COLUMN archive_epoch, DROP COLUMN archive_roll_over_count,
--     DROP COLUMN archive_seq_number, DROP COLUMN last_reset_at, DROP COLUMN at_risk_alert_sent_at;

CREATE TABLE cosec_raw_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id       uuid NOT NULL REFERENCES cosec_devices(id) ON DELETE CASCADE,
  epoch           integer NOT NULL DEFAULT 0,
  roll_over_count integer NOT NULL,
  seq_number      integer NOT NULL,
  event_id        integer NOT NULL,
  event_time      timestamptz NOT NULL,
  device_date     text,          -- date and time as the door printed them (door local time)
  device_time     text,
  detail1         bigint,
  detail2         bigint,
  detail3         bigint,
  detail4         bigint,
  detail5         text,
  raw             text NOT NULL, -- the event record exactly as received
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, epoch, roll_over_count, seq_number)
);

CREATE INDEX idx_cosec_raw_events_device_time ON cosec_raw_events (device_id, event_time DESC);
CREATE INDEX idx_cosec_raw_events_event_id ON cosec_raw_events (event_id);

ALTER TABLE cosec_raw_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "authenticated read cosec_raw_events"
  ON cosec_raw_events FOR SELECT TO authenticated USING (true);

ALTER TABLE cosec_devices
  ADD COLUMN archive_epoch           integer NOT NULL DEFAULT 0,
  ADD COLUMN archive_roll_over_count integer NOT NULL DEFAULT 0,
  ADD COLUMN archive_seq_number      integer NOT NULL DEFAULT 0,
  ADD COLUMN last_reset_at           timestamptz,
  ADD COLUMN at_risk_alert_sent_at   timestamptz;
