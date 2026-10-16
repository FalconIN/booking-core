#!/usr/bin/env bash
# Restore drill (BUILD.md 8.7): restore the latest backup into a throwaway
# database and run sanity queries (row counts, latest booking, foreign-key
# integrity). Run it every two months (RUNBOOK.md). Never touches the live DB.
#
#   VENUE_SLUG, BACKUP_DIR, BACKUP_ENCRYPTION, BACKUP_PASSPHRASE_FILE as in backup.sh
#   BACKUP_AGE_IDENTITY_FILE   age identity (when BACKUP_ENCRYPTION=age)
#   RESTORE_ADMIN_DATABASE_URL postgres:// URL of a role allowed to CREATE/DROP DATABASE
#   BACKUP_REMOTE              optional rclone source; the latest file is fetched into BACKUP_DIR first
# Usage: restore-test.sh [--dry-run] [backup-file]
set -euo pipefail

DRY_RUN=0
FILE=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -*) echo "unknown argument: $arg" >&2; exit 2 ;;
    *) FILE="$arg" ;;
  esac
done

STEP=0
step() { STEP=$((STEP + 1)); echo "STEP ${STEP}: $*"; }

: "${VENUE_SLUG:?VENUE_SLUG is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
: "${RESTORE_ADMIN_DATABASE_URL:?RESTORE_ADMIN_DATABASE_URL is required}"
ENC="${BACKUP_ENCRYPTION:-gpg}"
SCRATCH="restore_test_$(date -u +%Y%m%d%H%M%S)_$$"

step "choose backup file"
if [ -z "$FILE" ]; then
  if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] latest ${VENUE_SLUG}-*.sql.${ENC} in ${BACKUP_DIR} (fetched from BACKUP_REMOTE first if set)"; FILE="<latest>";
  else
    if [ -n "${BACKUP_REMOTE:-}" ]; then
      latest_remote="$(rclone lsf "$BACKUP_REMOTE" | grep "^${VENUE_SLUG}-" | sort | tail -1)"
      rclone copyto "${BACKUP_REMOTE}/${latest_remote}" "${BACKUP_DIR}/${latest_remote}"
    fi
    FILE="$(ls "$BACKUP_DIR"/"${VENUE_SLUG}"-*.sql."${ENC}" | sort | tail -1)"
  fi
fi
echo "  using ${FILE}"

# Replace only the database name in the admin URL (keeps host/user/password from env).
db_url() { printf '%s' "$RESTORE_ADMIN_DATABASE_URL" | sed -E "s#(/)[^/?]*(\?|$)#\1$1\2#"; }

step "create throwaway database ${SCRATCH}"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] psql \"\$RESTORE_ADMIN_DATABASE_URL\" -c 'CREATE DATABASE ${SCRATCH}'"
  echo "  [dry-run] decrypt (${ENC}) | psql ${SCRATCH}"
  echo "  [dry-run] sanity queries: table counts, latest booking, orphan checks"
  echo "  [dry-run] DROP DATABASE ${SCRATCH}"
  exit 0
fi
psql -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE ${SCRATCH}" "$RESTORE_ADMIN_DATABASE_URL"
cleanup() { psql -q -c "DROP DATABASE IF EXISTS ${SCRATCH}" "$RESTORE_ADMIN_DATABASE_URL" >/dev/null 2>&1 || true; }
trap cleanup EXIT
TARGET="$(db_url "$SCRATCH")"

step "decrypt and restore"
case "$ENC" in
  gpg) gpg --batch --yes --pinentry-mode loopback --passphrase-file "${BACKUP_PASSPHRASE_FILE:?BACKUP_PASSPHRASE_FILE is required}" --decrypt "$FILE" | psql -v ON_ERROR_STOP=1 -q -o /dev/null "$TARGET" ;;
  age) age -d -i "${BACKUP_AGE_IDENTITY_FILE:?BACKUP_AGE_IDENTITY_FILE is required}" "$FILE" | psql -v ON_ERROR_STOP=1 -q -o /dev/null "$TARGET" ;;
  *) echo "BACKUP_ENCRYPTION must be gpg or age" >&2; exit 2 ;;
esac

step "sanity queries"
q() { psql -At -v ON_ERROR_STOP=1 -c "$1" "$TARGET"; }
for t in customers bookings booking_consumption booking_items payments refunds audit_log; do
  echo "  ${t}: $(q "SELECT count(*) FROM ${t}") rows"
done
echo "  latest booking: $(q "SELECT coalesce(max(created_at)::text, 'none') FROM bookings")"
orphans="$(q "SELECT (SELECT count(*) FROM bookings b LEFT JOIN customers c ON c.id = b.customer_id WHERE c.id IS NULL)
              + (SELECT count(*) FROM payments p LEFT JOIN bookings b ON b.id = p.booking_id WHERE b.id IS NULL)
              + (SELECT count(*) FROM booking_consumption bc LEFT JOIN bookings b ON b.id = bc.booking_id WHERE b.id IS NULL)")"
echo "  foreign-key orphans: ${orphans}"
[ "$orphans" = "0" ] || { echo "RESTORE TEST FAILED: orphaned rows" >&2; exit 1; }
migrations="$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null || echo 'n/a')"
echo "  applied migrations: ${migrations}"

step "drop throwaway database"
echo "RESTORE TEST PASSED"
