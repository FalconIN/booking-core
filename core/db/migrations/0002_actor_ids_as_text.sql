-- 0002_actor_ids_as_text.sql
-- bookings.created_by, blocks.created_by, refunds.created_by and
-- audit_log.actor_id were typed `uuid` in 0001, on the assumption an actor
-- id is always one of our own uuid customer ids. It isn't: staff/admin
-- actors are identified by their Firebase auth uid (an arbitrary string,
-- not a uuid), surfaced by Phase 3's admin-create path
-- (admin-booking-blocks-slot) the first time something actually wrote a
-- staff actor's id into one of these columns. Widening to `text` covers
-- both a customer's uuid and a Firebase uid without needing two columns.

ALTER TABLE bookings ALTER COLUMN created_by TYPE text;
ALTER TABLE blocks ALTER COLUMN created_by TYPE text;
ALTER TABLE refunds ALTER COLUMN created_by TYPE text;
ALTER TABLE audit_log ALTER COLUMN actor_id TYPE text;
