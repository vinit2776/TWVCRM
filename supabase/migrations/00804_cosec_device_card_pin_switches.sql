-- Door devices differ in more than "has a fingerprint scanner". Two more switches
-- sit beside supports_biometric so a device with no display or keypad (TWV-D-006)
-- can be described, and a PIN is never issued for it.
--
-- supports_card: the CRM issues and asks for cards at this door (a policy switch;
--   the reader may be physically able to read cards even when this is off).
-- supports_pin: the door has a keypad, so a PIN can be typed. A hardware fact.
--
-- Both default to TRUE so every existing device keeps today's behaviour.
ALTER TABLE cosec_devices
  ADD COLUMN IF NOT EXISTS supports_card boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS supports_pin  boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN cosec_devices.supports_card IS
  'TRUE when cards are issued and asked for at this door. Policy switch; can be turned on later without code changes.';
COMMENT ON COLUMN cosec_devices.supports_pin IS
  'TRUE when the door has a keypad so a PIN can be typed. FALSE for devices with no display or keypad: no PIN is generated, pushed or emailed for them.';

-- Rollback:
--   ALTER TABLE cosec_devices DROP COLUMN supports_pin, DROP COLUMN supports_card;
