#!/usr/bin/env bash
# P2-16 step M (human, 7 Dec 2026): run `pnpm gate:phase --part staging` from the operator's OWN terminal.
# Staging secrets never land in a file on the laptop (CLAUDE.md "Secrets"):
#   - staging basic auth is typed into hidden prompts and lives only in this process's environment;
#   - the admin session cookie is typed into a hidden prompt, written to a 0600 temp file, deleted at exit;
#   - the VPS SSH key is used through ssh-agent (the gate's ssh runs with BatchMode=yes).
# Before: Claude takes the freeze (`pnpm parallel staging freeze "P2-16 smoke"`); after: Claude opens it.
# Usage: VPS_SSH_USER=<your VPS admin user> bash scripts/gate-staging-run.sh [--load-seed] [extra gate:phase args]
#   --load-seed: seed the load-test data on staging and mint LOAD_CUSTOMERS (default 1,000) sessions first, so the
#   k6 smoke's signed-in flows run (scripts/lib/staging-load-seed.sh); everything is removed again at exit.
# Optional env passed through: STAGING_URL (default https://staging.mozrewards.com), LOAD_TOKENS_FILE, SHOP_CODE,
# VUS, DURATION, OUT (report folder, default .artifacts/P2-16/gate-staging).
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${VPS_SSH_USER:-}" ]]; then
  echo "Set VPS_SSH_USER to your own VPS admin user (one of: $(ls infra/host/files/admins | sed 's/\.pub$//' | paste -sd' ')); never guess it (KI-132)." >&2
  exit 2
fi
export VPS_SSH_USER
if ! ssh-add -l >/dev/null 2>&1; then
  echo 'No key in ssh-agent. Run: eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin   (then run this again in the same terminal)' >&2
  exit 2
fi

export STAGING_URL="${STAGING_URL:-https://staging.mozrewards.com}"
default_user="$(sed -n 's/^BASIC_AUTH_USER=//p' infra/deploy/staging.env)"
read -rp "Staging basic-auth user [${default_user}]: " STAGING_BASIC_AUTH_USER
STAGING_BASIC_AUTH_USER="${STAGING_BASIC_AUTH_USER:-$default_user}"
read -rsp "Staging basic-auth password (hidden): " STAGING_BASIC_AUTH_PASSWORD
echo
if [[ -z "$STAGING_BASIC_AUTH_USER" || -z "$STAGING_BASIC_AUTH_PASSWORD" ]]; then
  echo "Basic auth user and password are both needed." >&2
  exit 2
fi
export STAGING_BASIC_AUTH_USER STAGING_BASIC_AUTH_PASSWORD

cookie_dir="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && echo "$HOME/.cache/moz-staging")"
# A run killed outright (SIGKILL, crash) leaves its cookie file: clear old ones first (security review LOW, 7 Dec).
rm -f "$cookie_dir"/moz-admin-cookie.*
ADMIN_COOKIE_FILE="$(umask 077 && mktemp "$cookie_dir/moz-admin-cookie.XXXXXX")"
trap 'rm -f "$ADMIN_COOKIE_FILE"' EXIT
read -rsp "Staging admin session cookie as name=value (hidden; Enter to skip the System page read): " cookie
echo
if [[ -n "$cookie" ]]; then
  if [[ "$cookie" != *=* ]]; then
    echo "The cookie must look like name=value." >&2
    exit 2
  fi
  printf '%s\n' "$cookie" >"$ADMIN_COOKIE_FILE"
  export ADMIN_COOKIE_FILE
else
  rm -f "$ADMIN_COOKIE_FILE"
fi
unset cookie

if [[ "${1:-}" == "--load-seed" ]]; then
  shift
  # shellcheck source=lib/staging-load-seed.sh
  source scripts/lib/staging-load-seed.sh
  trap 'rm -f "$ADMIN_COOKIE_FILE"; load_cleanup' EXIT
  load_seed_up "${LOAD_CUSTOMERS:-1000}"
fi

set +e
pnpm -s gate:phase --part staging --out "${OUT:-.artifacts/P2-16/gate-staging}" "$@"
status=$?
set -e
echo "gate:phase --part staging exit ${status}; report in ${OUT:-.artifacts/P2-16/gate-staging}"
exit "$status"
