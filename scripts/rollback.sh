#!/usr/bin/env bash
# Switch the live symlink back to a previous release. WRITTEN AND
# SYNTAX-CHECKED ONLY: never executed against a real host.
#
# Usage: rollback.sh [tag] [--dry-run]   (default tag: shared/.previous)
# Database migrations are forward-only and are NOT undone: code and schema must
# stay compatible across one release (expand/contract), see RUNBOOK.md.
set -euo pipefail

TAG=""
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -*) echo "unknown argument: $arg" >&2; exit 2 ;;
    *) TAG="$arg" ;;
  esac
done
: "${VENUE_SLUG:?VENUE_SLUG is required}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/${VENUE_SLUG}}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-3000}/health}"

STEP=0
step() { STEP=$((STEP + 1)); echo "STEP ${STEP}: $*"; }
run() { if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

step "choose release to restore"
if [ -z "$TAG" ]; then
  if [ "$DRY_RUN" = 1 ]; then TAG="<contents of ${DEPLOY_ROOT}/shared/.previous>"; else TAG="$(cat "${DEPLOY_ROOT}/shared/.previous")"; fi
fi
TARGET="${DEPLOY_ROOT}/releases/${TAG}"
echo "  ${TARGET}"
if [ "$DRY_RUN" = 0 ] && [ ! -d "$TARGET" ]; then echo "release directory not found: ${TARGET}" >&2; exit 1; fi

step "switch the current symlink"
run ln -sfn "$TARGET" "${DEPLOY_ROOT}/current.next"
run mv -T "${DEPLOY_ROOT}/current.next" "${DEPLOY_ROOT}/current"

step "pm2 reload"
run pm2 startOrReload "${PM2_ECOSYSTEM:-${DEPLOY_ROOT}/current/ecosystem.config.cjs}" --update-env

step "health check ${HEALTH_URL}"
if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] curl ${HEALTH_URL} | grep ok";
else
  curl -fsS -m 10 --retry 5 --retry-delay 3 --retry-connrefused "$HEALTH_URL" | grep -q "ok" || { echo "health check failed after rollback" >&2; exit 1; }
fi
echo "rolled back to ${TAG}"
