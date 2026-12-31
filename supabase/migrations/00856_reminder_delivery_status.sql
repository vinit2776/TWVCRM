-- 00856_reminder_delivery_status.sql
--
-- Payment-reminder history said "sent" for ever, even when WhatsApp later
-- reported the message delivered, read or failed. Those reports are already
-- saved on whatsapp_messages; a reminder just had no link to its message.
--
--   * whatsapp_messages.delivered_at / read_at: when each report arrived.
--   * provider_message_id on both reminder tables: MSG91's request id, equal to
--     whatsapp_messages.wa_message_id. One message can cover several invoices.
--   * receivable_reminder_sends may say 'sms', for a reminder that fell back to SMS.
--
-- Past reminders are linked by phone number and time. Checked on production
-- 2026-12-31: every WhatsApp row since 2026-06-05 has its message at most 1.7s before it.
--
-- RLS: both reminder tables and whatsapp_messages keep their existing policies.
--
-- Rollback:
--   ALTER TABLE billing_reminder_sends DROP COLUMN provider_message_id;
--   ALTER TABLE receivable_reminder_sends DROP COLUMN provider_message_id;
--   ALTER TABLE whatsapp_messages DROP COLUMN delivered_at, DROP COLUMN read_at;
--   (rows relabelled from whatsapp to sms stay sms: that is what was sent)

ALTER TABLE whatsapp_messages
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

ALTER TABLE billing_reminder_sends ADD COLUMN IF NOT EXISTS provider_message_id TEXT;
ALTER TABLE receivable_reminder_sends ADD COLUMN IF NOT EXISTS provider_message_id TEXT;

COMMENT ON COLUMN billing_reminder_sends.provider_message_id IS
  'MSG91 request id; joins whatsapp_messages.wa_message_id for delivered/read status';
COMMENT ON COLUMN receivable_reminder_sends.provider_message_id IS
  'MSG91 request id; joins whatsapp_messages.wa_message_id for delivered/read status';

ALTER TABLE receivable_reminder_sends DROP CONSTRAINT IF EXISTS receivable_reminder_sends_channel_check;
ALTER TABLE receivable_reminder_sends ADD CONSTRAINT receivable_reminder_sends_channel_check
  CHECK (channel IN ('email', 'whatsapp', 'sms'));

-- The last report's time is all that was kept for past messages.
UPDATE whatsapp_messages SET delivered_at = updated_at
 WHERE direction = 'outbound' AND status = 'delivered' AND delivered_at IS NULL;
UPDATE whatsapp_messages SET read_at = updated_at
 WHERE direction = 'outbound' AND status = 'read' AND read_at IS NULL;

WITH matched AS (
  SELECT r.id, m.wa_message_id, m.channel
    FROM billing_reminder_sends r
    CROSS JOIN LATERAL (
      SELECT w.wa_message_id, w.channel
        FROM whatsapp_messages w
       WHERE w.direction = 'outbound'
         AND w.template_name IN ('payment_reminder', 'dlt_payment_reminder')
         AND right(regexp_replace(w.to_number, '\D', '', 'g'), 10) = right(regexp_replace(r.recipient, '\D', '', 'g'), 10)
         AND w.created_at <= r.sent_at
         AND w.created_at > r.sent_at - INTERVAL '15 seconds'
       ORDER BY w.created_at DESC
       LIMIT 1
    ) m
   WHERE r.channel = 'whatsapp' AND r.status = 'sent' AND r.provider_message_id IS NULL
)
UPDATE billing_reminder_sends r
   SET provider_message_id = matched.wa_message_id, channel = matched.channel
  FROM matched WHERE matched.id = r.id;

WITH matched AS (
  SELECT r.id, m.wa_message_id, m.channel
    FROM receivable_reminder_sends r
    CROSS JOIN LATERAL (
      SELECT w.wa_message_id, w.channel
        FROM whatsapp_messages w
       WHERE w.direction = 'outbound'
         AND w.template_name IN ('payment_reminder', 'dlt_payment_reminder')
         AND right(regexp_replace(w.to_number, '\D', '', 'g'), 10) = right(regexp_replace(r.recipient, '\D', '', 'g'), 10)
         AND w.created_at <= r.created_at
         AND w.created_at > r.created_at - INTERVAL '15 seconds'
       ORDER BY w.created_at DESC
       LIMIT 1
    ) m
   WHERE r.channel = 'whatsapp' AND r.status = 'sent' AND r.provider_message_id IS NULL
)
UPDATE receivable_reminder_sends r
   SET provider_message_id = matched.wa_message_id, channel = matched.channel
  FROM matched WHERE matched.id = r.id;
