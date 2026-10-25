-- 0006_payment_status_partially_paid.sql
-- Deposits (DECISIONS D11.3) gave bookings a third money state that the
-- original CHECK had no name for: the venue has taken the deposit online and
-- the balance is still owing. Until now the Stripe path wrote 'paid' for it,
-- which said the booking was settled when $300 of $400 was outstanding, and
-- the manual path wrote 'processing', which means "an intent is in flight".
--
-- Expand/contract: this only WIDENS the constraint, so the previous release
-- keeps working — it never writes the new value, and nothing matches
-- payment_status exhaustively, so reading one is safe.
ALTER TABLE bookings DROP CONSTRAINT bookings_payment_status_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_payment_status_check
  CHECK (payment_status IN ('unpaid', 'processing', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'failed'));
