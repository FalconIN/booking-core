# RUNBOOK

Operating one venue of the booking platform. Replace `<slug>` with the venue's slug. Every host, path and key below comes from that venue's `.env`; nothing is hard-coded.

> **Status of the scripts.** `deploy.sh` and `rollback.sh` were written and syntax-checked and their `--dry-run` is tested, but they have **never been run against a real host**. Do a rehearsal on a throwaway server before the first real deploy. `backup.sh` and `restore-test.sh` HAVE been run for real against a local database (see `tests/integration/ops-scripts.test.js`).

## 1. Per-venue isolation on the host

One venue = one Linux user, one Postgres database, one Postgres app role (plus one owner role for migrations), one `.env`, one PM2 app pair (`<slug>-web`, `<slug>-worker`). **Never share any of these between venues.** Layout under `/srv/<slug>/`:

```
releases/<tag>/     one directory per release (a bundle: core + this venue only)
current             symlink to the live release
shared/.env         secrets; never inside a release, never in git
shared/.previous    tag of the release that was live before the last deploy
```

## 2. Deploy

1. Merge, run `npm run check` locally, tag: `git tag v1.2.3`.
2. On the host as the venue's user: `VENUE_SLUG=<slug> REPO_DIR=/path/to/checkout scripts/deploy.sh v1.2.3 --dry-run` and read the steps.
3. Run it again without `--dry-run`. It: verifies the tag, takes a pre-deploy backup, builds the venue-only bundle from the tag, links `shared/.env`, runs `npm ci --omit=dev`, runs migrations, flips `current`, reloads PM2, and health-checks `/health` for the word `ok`.
4. If the health check fails it **rolls back automatically** to the previous release and exits non-zero.

**Migrations are forward-only.** A rollback restores code, not schema. Therefore every migration must keep the previous release working (expand/contract): add columns/tables first, switch code, drop old things in a later release. A migration that cannot satisfy that needs a deliberate maintenance window and a database restore plan.

## 3. Rollback

`VENUE_SLUG=<slug> scripts/rollback.sh` (defaults to `shared/.previous`) or `scripts/rollback.sh v1.2.2`. It flips `current`, reloads PM2 and health-checks. If the bad release also ran a destructive migration, restore from the pre-deploy backup (section 5).

Never edit files on a live server by hand. Fix in the repo, tag, deploy. Back up before touching anything live.

## 4. Backups

`scripts/backup.sh` (cron nightly, as the venue's user): `pg_dump` streamed straight into gpg or age (the plaintext never touches disk), uploaded with rclone to S3-compatible storage (Backblaze B2), retention 7 daily / 4 weekly / 6 monthly, then pings `BACKUP_STATUS_URL` (and `/fail` on failure). Variables are documented at the top of the script. Set `BACKUP_REMOTE`: without it the backup stays on the same machine, which is NOT off-site.

Keep the encryption passphrase/private key **outside** the server (password manager plus a printed copy in a safe). A backup you cannot decrypt is not a backup.

## 5. Restore drill (every two months)

`scripts/restore-test.sh` fetches the latest backup, decrypts it, restores it into a throwaway database, prints row counts, the latest booking time and foreign-key orphan counts (must be 0), then drops the database. Put a recurring reminder in a calendar. Record each drill's date and result in your own log. A failed drill is an incident: fix the backup chain the same day.

To actually restore after a disaster: create an empty database and role, then `gpg --decrypt <file> | psql <new database url>`, run `node scripts/migrate.mjs`, point `.env` at it, reload.

## 6. Rebuild from nothing (hardware failure checklist)

1. New Linux server; install Node (see `package.json` engines), Postgres 16, PM2, rclone, gpg/age, a reverse proxy with TLS.
2. Create the venue user, database, owner and app roles (`scripts/setup-db-roles.mjs` sets the app role password from `APP_DB_PASSWORD`).
3. Recreate `/srv/<slug>/shared/.env` from the password manager (see `.env.example`).
4. Fetch the latest backup with rclone and restore (section 5).
5. `scripts/deploy.sh <latest tag>` (skip the pre-deploy backup step only if the database is empty).
6. Point DNS at the new host; confirm `/health` returns `ok`.
7. Stripe: confirm the webhook endpoint URL and secret; Twilio: status-callback URL.
8. Re-add the cron entries (backup nightly) and the uptime monitor.
9. Run a test booking and a test refund in Stripe test mode before announcing.

## 7. Monitors

Add an uptime monitor on `https://<domain>/health` that checks for the keyword `ok` (503 with `unavailable` means the database is unreachable). `/ready` is internal-only (IP allowlist in `READY_ALLOWLIST_IPS`) and also checks migrations are current.

## 8. Rotating secrets

Change one secret at a time in `shared/.env`, then `pm2 reload <slug>-web <slug>-worker --update-env`, then verify: a login, a test payment (test mode), `/health`. Stripe webhook secret: roll in the Stripe dashboard (it keeps the old one valid briefly), update `.env`, reload. Firebase service account: create a new key, update `.env`, reload, delete the old key. Database passwords: `ALTER ROLE` then update `.env` and reload together.

## 9. Stripe webhook outage

Symptoms: customers paid but bookings stay `held` or expire. Stripe retries failed webhooks for up to three days, and the handler is idempotent (deduplicated by event id), so most outages heal themselves once the endpoint is back. After an outage: check Stripe Dashboard > Developers > Webhooks for failed deliveries and resend them. Late payments are handled automatically (booking confirmed if still free, otherwise refunded in full and the customer notified). Then run `node scripts/reconcile-payments.mjs` (dry-run by default) to list bookings whose `paid_cents` disagree with Stripe; add `--apply` only after reading the list (it corrects `paid_cents` and audit-logs each change).

## 10. A stuck hold

Holds expire by themselves: lazily on every booking write and via the worker's sweeper, and availability ignores expired holds. If a slot looks blocked, check the admin Bookings table (filter state `held`), open the booking, and cancel it with a reason (that releases capacity). If the worker is down, `pm2 status`; a down worker never blocks bookings because expiry is also lazy.

## 11. Reading the audit log

Admin UI > Audit (admin role only), filterable by actor, entity and date range. Every admin action, refund, manual payment, customer export, correction and anonymisation records who, when, before and after. Booking timelines also appear on each booking's detail page.

## 12. Privacy requests (NZ Privacy Act 2020)

Admin UI > Customers > detail: **Export data (JSON)** returns everything held; staff can correct details; **Anonymise** replaces personal fields while keeping financial records and booking history. All are audit-logged. Retention: keep booking and payment records for the period your accountant requires (typically 7 years for tax), anonymise personal data on request or when no longer needed, and delete old backups on the retention schedule above.

## 13. Importing bookings from a previous system

See `scripts/samples/` for a sample CSV and mapping. Always dry-run first: `node scripts/import-bookings.mjs --file=bookings.csv --map=mapping.json`, fix every reported row, then add `--apply`. Re-running a file creates nothing new. Imports never send notifications and never call Stripe.
