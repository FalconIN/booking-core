#!/usr/bin/env bash
# Nightly encrypted backup (BUILD.md 8.7): pg_dump -> encrypt -> upload to
# S3-compatible storage (rclone) -> retention (7 daily / 4 weekly / 6 monthly)
# -> ping a status URL on success and failure.
#
# Every host, path and key comes from the environment; nothing is hard-coded.
#   VENUE_SLUG                 venue this backup belongs to (file name prefix)
#   BACKUP_DATABASE_URL        postgres:// URL of a role that can pg_dump (default: MIGRATE_DATABASE_URL)
#   BACKUP_DIR                 local staging/archive directory
#   BACKUP_ENCRYPTION          gpg (default) or age
#   BACKUP_PASSPHRASE_FILE     gpg symmetric passphrase file (when gpg and no recipient)
#   BACKUP_GPG_RECIPIENT       gpg public-key recipient (alternative to passphrase)
#   BACKUP_AGE_RECIPIENT       age recipient (when BACKUP_ENCRYPTION=age)
#   BACKUP_REMOTE              rclone destination, e.g. b2:bucket/venue (optional: local only if unset)
#   BACKUP_STATUS_URL          optional; GET on success, GET <url>/fail on failure
# Flags: --dry-run  print every step, change nothing.
set -euo pipefail

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STEP=0
step() { STEP=$((STEP + 1)); echo "STEP ${STEP}: $*"; }
run() { if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

ping_status() {
  [ -n "${BACKUP_STATUS_URL:-}" ] || return 0
  if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] ping ${BACKUP_STATUS_URL}$1"; return 0; fi
  curl -fsS -m 15 --retry 3 -o /dev/null "${BACKUP_STATUS_URL}$1" || true
}
on_error() { echo "backup FAILED" >&2; ping_status "/fail"; }
trap on_error ERR

: "${VENUE_SLUG:?VENUE_SLUG is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
DB_URL="${BACKUP_DATABASE_URL:-${MIGRATE_DATABASE_URL:-}}"
: "${DB_URL:?BACKUP_DATABASE_URL (or MIGRATE_DATABASE_URL) is required}"
ENC="${BACKUP_ENCRYPTION:-gpg}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
BASE="${VENUE_SLUG}-${STAMP}.sql"
OUT="${BACKUP_DIR}/${BASE}.${ENC}"

step "prepare ${BACKUP_DIR}"
run mkdir -p "$BACKUP_DIR"

step "pg_dump (plain SQL, no owners/privileges) and encrypt with ${ENC} -> ${OUT}"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] pg_dump --no-owner --no-privileges \"\$DB_URL\" | ${ENC} -> ${OUT}"
else
  # The plaintext dump never touches disk: it streams straight into the encryptor.
  case "$ENC" in
    gpg)
      if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
        pg_dump --no-owner --no-privileges "$DB_URL" | gpg --batch --yes --trust-model always --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$OUT"
      else
        : "${BACKUP_PASSPHRASE_FILE:?BACKUP_PASSPHRASE_FILE or BACKUP_GPG_RECIPIENT is required}"
        pg_dump --no-owner --no-privileges "$DB_URL" | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 --output "$OUT"
      fi ;;
    age)
      : "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT is required}"
      pg_dump --no-owner --no-privileges "$DB_URL" | age -r "$BACKUP_AGE_RECIPIENT" -o "$OUT" ;;
    *) echo "BACKUP_ENCRYPTION must be gpg or age" >&2; exit 2 ;;
  esac
  [ -s "$OUT" ] || { echo "backup file is empty" >&2; exit 1; }
fi

if [ -n "${BACKUP_REMOTE:-}" ]; then
  step "upload to ${BACKUP_REMOTE}"
  run rclone copyto "$OUT" "${BACKUP_REMOTE}/$(basename "$OUT")"

  step "retention on remote (7 daily, 4 weekly, 6 monthly)"
  if [ "$DRY_RUN" = 1 ]; then
    echo "  [dry-run] rclone lsf ${BACKUP_REMOTE} | node scripts/lib/retention.mjs | rclone deletefile each"
  else
    rclone lsf "$BACKUP_REMOTE" | node "$SCRIPT_DIR/lib/retention.mjs" | while read -r old; do
      [ -n "$old" ] && rclone deletefile "${BACKUP_REMOTE}/${old}"
    done
  fi
else
  step "BACKUP_REMOTE not set: keeping the backup locally only (NOT off-site)"
fi

step "retention on local archive"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] ls ${BACKUP_DIR} | node scripts/lib/retention.mjs | rm each"
else
  ls "$BACKUP_DIR" | grep "^${VENUE_SLUG}-" | node "$SCRIPT_DIR/lib/retention.mjs" | while read -r old; do
    [ -n "$old" ] && rm -f "${BACKUP_DIR}/${old}"
  done
fi

step "ping status URL"
ping_status ""
echo "backup complete: ${OUT}"
