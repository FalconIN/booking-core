-- 0004_booking_external_ref.sql
-- Imported bookings (BUILD.md 8.8) carry the previous system's reference so a
-- re-run of the same file creates nothing new (idempotent import).
ALTER TABLE bookings ADD COLUMN external_ref text;
CREATE UNIQUE INDEX uniq_bookings_import_external_ref ON bookings (external_ref) WHERE source = 'import' AND external_ref IS NOT NULL;
