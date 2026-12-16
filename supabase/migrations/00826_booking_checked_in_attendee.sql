-- Who actually used the room, recorded at check-in on booking-aggregator
-- bookings. The booked name (guest_name / guest_phone) is never overwritten;
-- these columns only hold the person who turned up when it was someone else.
-- All null means the booked person came.
--
-- Rollback: ALTER TABLE bookings DROP COLUMN checked_in_name, DROP COLUMN
-- checked_in_phone, DROP COLUMN checked_in_email, DROP COLUMN checked_in_company;
ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS checked_in_name text,
  ADD COLUMN IF NOT EXISTS checked_in_phone text,
  ADD COLUMN IF NOT EXISTS checked_in_email text,
  ADD COLUMN IF NOT EXISTS checked_in_company text;
