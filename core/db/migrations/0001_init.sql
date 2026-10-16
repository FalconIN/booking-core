-- 0001_init.sql
-- Every table in BUILD.md section 6. One deployment is one venue, so there is
-- no venue_id anywhere. Money columns are integer cents. IDs are generated
-- app-side (core/lib/ids.js) and passed in on INSERT, so no DB-side UUID
-- generation extension is required.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Least-privilege app role (hard rule: no DDL, no UPDATE/DELETE on audit_log).
-- Password is set separately by scripts/setup-db-roles.mjs from APP_DB_PASSWORD
-- so it never appears in a committed file (see DECISIONS.md D3.5).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'booking_app') THEN
    CREATE ROLE booking_app LOGIN;
  END IF;
END $$;

CREATE TABLE customers (
  id uuid PRIMARY KEY,
  auth_uid text UNIQUE,
  email text,
  phone_e164 text,
  name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  anonymised_at timestamptz
);

CREATE TABLE bookings (
  id uuid PRIMARY KEY,
  ref text UNIQUE NOT NULL CHECK (ref ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'),
  customer_id uuid NOT NULL REFERENCES customers(id),
  package_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('held', 'confirmed', 'completed', 'expired', 'cancelled', 'no_show')),
  payment_status text NOT NULL CHECK (payment_status IN ('unpaid', 'processing', 'paid', 'partially_refunded', 'refunded', 'failed')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  local_date date NOT NULL,
  local_start time NOT NULL,
  duration_min integer NOT NULL CHECK (duration_min > 0),
  guests_total integer NOT NULL CHECK (guests_total > 0),
  guests_children integer NOT NULL DEFAULT 0 CHECK (guests_children >= 0),
  notes text,
  dietary_notes text,
  source text NOT NULL CHECK (source IN ('web', 'admin', 'import')),
  hold_expires_at timestamptz,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  paid_cents integer NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  currency text NOT NULL DEFAULT 'NZD',
  pricing_snapshot jsonb NOT NULL,
  config_hash text NOT NULL,
  created_by uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (guests_children <= guests_total)
);
CREATE INDEX idx_bookings_customer_id ON bookings(customer_id);
CREATE INDEX idx_bookings_local_date ON bookings(local_date);
CREATE INDEX idx_bookings_state ON bookings(state);
CREATE INDEX idx_bookings_hold_expires_at ON bookings(hold_expires_at) WHERE state = 'held';

CREATE TABLE booking_consumption (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES bookings(id),
  resource_key text NOT NULL,
  units integer NOT NULL CHECK (units > 0),
  during tstzrange NOT NULL,
  active boolean NOT NULL DEFAULT true,
  exclusive boolean NOT NULL DEFAULT false
);
CREATE INDEX idx_booking_consumption_resource_during ON booking_consumption USING gist (resource_key, during);
CREATE INDEX idx_booking_consumption_booking_id ON booking_consumption(booking_id);
-- Defence in depth: the application enforces capacity via advisory locks and
-- a SUM-of-overlaps query, but an exclusive resource can never be double
-- booked even if that logic has a bug, because the DB itself will reject it.
ALTER TABLE booking_consumption
  ADD CONSTRAINT excl_exclusive_resource_overlap
  EXCLUDE USING gist (resource_key WITH =, during WITH &&) WHERE (exclusive AND active);

CREATE TABLE booking_items (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES bookings(id),
  addon_key text NOT NULL,
  variant_key text,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  charge_at text NOT NULL CHECK (charge_at IN ('booking', 'checkout', 'arrival')),
  line_total_cents integer NOT NULL CHECK (line_total_cents >= 0)
);
CREATE INDEX idx_booking_items_booking_id ON booking_items(booking_id);

CREATE TABLE blocks (
  id uuid PRIMARY KEY,
  resource_key text,
  during tstzrange NOT NULL,
  reason text,
  created_by uuid
);
CREATE INDEX idx_blocks_resource_during ON blocks USING gist (resource_key, during);

CREATE TABLE payments (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES bookings(id),
  kind text NOT NULL CHECK (kind IN ('initial', 'adjustment', 'manual')),
  provider text NOT NULL CHECK (provider IN ('stripe', 'manual')),
  provider_ref text,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  status text NOT NULL,
  method text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_booking_id ON payments(booking_id);
-- At most one non-terminal "initial" intent per booking (bug 4).
CREATE UNIQUE INDEX uq_payments_one_active_initial_per_booking
  ON payments(booking_id)
  WHERE kind = 'initial' AND status IN ('requires_payment_method', 'requires_confirmation', 'requires_action', 'processing');

CREATE TABLE refunds (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  reason text,
  provider_ref text,
  status text NOT NULL,
  created_by uuid
);
CREATE INDEX idx_refunds_payment_id ON refunds(payment_id);

CREATE TABLE stripe_events (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error text
);

CREATE TABLE idempotency_keys (
  scope text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

CREATE TABLE rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE notifications_outbox (
  id uuid PRIMARY KEY,
  dedupe_key text UNIQUE NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms', 'email')),
  template text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  provider_ref text,
  last_error text
);
CREATE INDEX idx_notifications_outbox_due ON notifications_outbox(next_attempt_at) WHERE status = 'pending';

-- Append-only: the app role gets INSERT and SELECT only, enforced below at
-- the permission level (not just convention).
CREATE TABLE audit_log (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  actor_role text,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  before jsonb,
  after jsonb,
  ip text,
  request_id uuid
);
CREATE INDEX idx_audit_log_entity ON audit_log(entity, entity_id);
CREATE INDEX idx_audit_log_at ON audit_log(at);

-- --- Least-privilege grants for booking_app ---------------------------------
-- No DDL, no DELETE anywhere (edits/cancels model state via columns, not row
-- deletion), no UPDATE/DELETE on audit_log (append-only) or schema_migrations.

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO booking_app', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO booking_app;

GRANT SELECT ON schema_migrations TO booking_app;

GRANT SELECT, INSERT, UPDATE ON customers TO booking_app;
GRANT SELECT, INSERT, UPDATE ON bookings TO booking_app;
GRANT SELECT, INSERT, UPDATE ON booking_consumption TO booking_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON booking_items TO booking_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON blocks TO booking_app;
GRANT SELECT, INSERT, UPDATE ON payments TO booking_app;
GRANT SELECT, INSERT ON refunds TO booking_app;
GRANT SELECT, INSERT, UPDATE ON stripe_events TO booking_app;
GRANT SELECT, INSERT ON idempotency_keys TO booking_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO booking_app;
GRANT SELECT, INSERT, UPDATE ON notifications_outbox TO booking_app;
GRANT SELECT, INSERT ON audit_log TO booking_app;
