-- 0003_payments_provider_fake.sql
-- payments.provider was CHECK IN ('stripe', 'manual') in 0001, so Phase 4
-- recorded fake-adapter payments as 'stripe' (the fake impersonates Stripe's
-- shape). That makes dev/test data indistinguishable from real Stripe money
-- in reports and reconciliation. Allow 'fake' so each adapter's payments are
-- recorded under their own name. Existing rows are left as-is: they cannot be
-- told apart retroactively, and dev/test databases are disposable.

ALTER TABLE payments DROP CONSTRAINT payments_provider_check;
ALTER TABLE payments ADD CONSTRAINT payments_provider_check CHECK (provider IN ('stripe', 'fake', 'manual'));
