#!/usr/bin/env bash
# Tag-based release deploy (BUILD.md 8.7). WRITTEN AND SYNTAX-CHECKED ONLY:
# it has never been executed against a real host. Read RUNBOOK.md first.
#
# Layout per venue on the host (one Linux user, DB, DB role and .env each):
#   ${DEPLOY_ROOT}/releases/<tag>/   one directory per release
#   ${DEPLOY_ROOT}/current           symlink to the live release
#   ${DEPLOY_ROOT}/shared/.env       the venue's secrets, never in a release
#   ${DEPLOY_ROOT}/shared/.previous  tag of the release that was live before
#
# Usage: deploy.sh <tag> [--dry-run]
#   VENUE_SLUG    venue to deploy (required)
#   DEPLOY_ROOT   default /srv/${VENUE_SLUG}
#   REPO_DIR      git checkout holding the tag (default: current directory)
#   HEALTH_URL    default http://127.0.0.1:${PORT:-3000}/health (must contain the word "ok")
#   PM2_ECOSYSTEM default ${DEPLOY_ROOT}/current/ecosystem.config.cjs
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
[ -n "$TAG" ] || { echo "usage: deploy.sh <tag> [--dry-run]" >&2; exit 2; }
: "${VENUE_SLUG:?VENUE_SLUG is required}"

DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/${VENUE_SLUG}}"
REPO_DIR="${REPO_DIR:-$PWD}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-3000}/health}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="${DEPLOY_ROOT}/releases/${TAG}"

STEP=0
step() { STEP=$((STEP + 1)); echo "STEP ${STEP}: $*"; }
run() { if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }
[ "$DRY_RUN" = 1 ] && echo "DRY RUN: nothing below is executed"

PREVIOUS=""
if [ -L "${DEPLOY_ROOT}/current" ]; then PREVIOUS="$(basename "$(readlink "${DEPLOY_ROOT}/current")")"; fi

health_check() {
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS -m 5 "$HEALTH_URL" | grep -q "ok"; then return 0; fi
    sleep 3
  done
  return 1
}

step "verify tag ${TAG} exists in ${REPO_DIR}"
run git -C "$REPO_DIR" rev-parse --verify "refs/tags/${TAG}"

step "pre-deploy database backup"
run "${SCRIPT_DIR}/backup.sh"

step "build the ${VENUE_SLUG}-only bundle from ${TAG} and unpack to ${RELEASE}"
run mkdir -p "$RELEASE"
run node "${SCRIPT_DIR}/bundle.mjs" --venue="$VENUE_SLUG" --ref="$TAG" --repo="$REPO_DIR" --out="${RELEASE}.tgz"
run tar -xzf "${RELEASE}.tgz" -C "$RELEASE"

step "link shared env"
run ln -sfn "${DEPLOY_ROOT}/shared/.env" "${RELEASE}/.env"

step "npm ci --omit=dev"
if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] (cd ${RELEASE} && npm ci --omit=dev)"; else (cd "$RELEASE" && npm ci --omit=dev); fi

step "run database migrations (forward-only; see RUNBOOK.md on expand/contract)"
if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] (cd ${RELEASE} && node --env-file=.env scripts/migrate.mjs)"; else (cd "$RELEASE" && node --env-file=.env scripts/migrate.mjs); fi

step "remember previous release (${PREVIOUS:-none}) and switch the current symlink"
if [ -n "$PREVIOUS" ]; then
  if [ "$DRY_RUN" = 1 ]; then echo "  [dry-run] echo ${PREVIOUS} > ${DEPLOY_ROOT}/shared/.previous"; else echo "$PREVIOUS" > "${DEPLOY_ROOT}/shared/.previous"; fi
fi
run ln -sfn "$RELEASE" "${DEPLOY_ROOT}/current.next"
run mv -T "${DEPLOY_ROOT}/current.next" "${DEPLOY_ROOT}/current"

step "pm2 reload (web and worker)"
run pm2 startOrReload "${PM2_ECOSYSTEM:-${DEPLOY_ROOT}/current/ecosystem.config.cjs}" --update-env

step "health check ${HEALTH_URL} (must return ok)"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] up to 10 tries, 3s apart"
  echo "  [dry-run] on failure: ${SCRIPT_DIR}/rollback.sh (automatic) and exit 1"
else
  if ! health_check; then
    echo "HEALTH CHECK FAILED: rolling back automatically" >&2
    if [ -n "$PREVIOUS" ]; then "${SCRIPT_DIR}/rollback.sh" "$PREVIOUS"; else echo "no previous release to roll back to" >&2; fi
    exit 1
  fi
fi

if [ "$DRY_RUN" = 1 ]; then echo "dry run complete: nothing was changed"; else echo "deployed ${TAG}"; fi
