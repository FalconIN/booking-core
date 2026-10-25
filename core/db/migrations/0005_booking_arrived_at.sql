-- 0005_booking_arrived_at.sql
-- Front-desk "mark arrived" (BUILD.md 8.6 staff actions). A timestamp, not a
-- state: arrival does not change the booking's lifecycle (complete / no-show
-- remain the terminal transitions).
ALTER TABLE bookings ADD COLUMN arrived_at timestamptz;
