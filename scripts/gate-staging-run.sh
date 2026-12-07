#!/usr/bin/env bash
# P2-16 step M (human, 7 Dec 2026): run `pnpm gate:phase --part staging` from the operator's OWN terminal.
# Staging secrets never land in a file on the laptop (CLAUDE.md "Secrets"):
#   - staging basic auth is typed into hidden prompts and lives only in this process's environment;
#   - the admin session cookie is typed into a hidden prompt, written to a 0600 temp file, deleted at exit;
#   - the VPS SSH key is used through ssh-agent (the gate's ssh runs with BatchMode=yes).
# Before: Claude takes the freeze (`pnpm parallel staging freeze "P2-16 smoke"`); after: Claude opens it.
# Usage: VPS_SSH_USER=<your VPS admin user> bash scripts/gate-staging-run.sh [--load-test-ip] [--load-seed | --launch]
#        [extra gate:phase args]
#   --load-seed: seed the load-test data on staging and mint LOAD_CUSTOMERS (default 1,000) sessions first, so the
#   k6 smoke's signed-in flows run (scripts/lib/staging-load-seed.sh); everything is removed again at exit.
#   --load-test-ip (P2-16 step N, H-83): exempt this laptop's IPv4 from staging's per-IP public-read limits for the
#   run (scripts/lib/staging-load-test-ip.sh: Cloudflare skip rule prompt, moz-deploy on/off, removal checked).
#   --launch (step N): the launch-tier load test (`pnpm test:load:launch`) instead of the gate, with the load seed
#   (LOAD_CUSTOMERS default 5,000). Step N: `--load-test-ip --launch`; the smoke re-run: `--load-test-ip --load-seed`.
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

# shellcheck source=lib/staging-prompts.sh
source scripts/lib/staging-prompts.sh
export STAGING_URL="${STAGING_URL:-https://staging.mozrewards.com}"
default_user="$(sed -n 's/^BASIC_AUTH_USER=//p' infra/deploy/staging.env)"

cookie_dir="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && echo "$HOME/.cache/moz-staging")"
# A run killed outright (SIGKILL, crash) leaves its cookie file: clear old ones first (security review LOW, 7 Dec).
rm -f "$cookie_dir"/moz-admin-cookie.* "$cookie_dir"/moz-auth-header.*
ADMIN_COOKIE_FILE="$(umask 077 && mktemp "$cookie_dir/moz-admin-cookie.XXXXXX")"
trap 'rm -f "$ADMIN_COOKIE_FILE" "$cookie_dir"/moz-auth-header.*' EXIT

# Every prompt is hidden; a cookie pasted at the wrong one is dropped unused and asked again (step K2). Step K3:
# the user is staging's own (never echoed), and the preflight proves the password and the admin cookie with one
# request each before anything below changes staging; a wrong one is asked again (3 tries), never run through.
staging_ask_user "$default_user" || exit 2
export STAGING_BASIC_AUTH_USER
staging_ask_password || exit 2
# The value goes straight into the 0600 file (never a variable of this script); an empty file = skipped.
staging_ask_admin_cookie "$ADMIN_COOKIE_FILE" || exit 2
if [[ -s "$ADMIN_COOKIE_FILE" ]]; then
  export ADMIN_COOKIE_FILE
else
  rm -f "$ADMIN_COOKIE_FILE"
fi

load_seed=0
load_ip=0
launch=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --load-seed) load_seed=1 ;;
    --load-test-ip) load_ip=1 ;;
    --launch) launch=1 load_seed=1 ;;
    *) break ;;
  esac
  shift
done

# Exit: seed first (its token file lives in web-1's /tmp), then the exemption (it restarts web-1/web-2). A failed
# cleanup makes the run fail.
cleanup_all() {
  local rc=0
  rm -f "$ADMIN_COOKIE_FILE"
  if ((load_seed)); then load_cleanup || rc=1; fi
  if ((load_ip)); then load_ip_cleanup || rc=1; fi
  rm -f "$cookie_dir"/moz-auth-header.*
  return "$rc"
}
if ((load_seed || load_ip)); then
  # shellcheck source=lib/staging-load-seed.sh
  source scripts/lib/staging-load-seed.sh
  # shellcheck source=lib/staging-load-test-ip.sh
  source scripts/lib/staging-load-test-ip.sh
  trap 'st=$?; cleanup_all || { ((st)) || st=1; }; exit "$st"' EXIT
fi
# The exemption first: turning it on restarts web-1/web-2, which would lose the seed's token file in web-1's /tmp.
if ((load_ip)); then load_ip_up; fi
if ((load_seed)); then
  if ((launch)); then load_seed_up "${LOAD_CUSTOMERS:-5000}"; else load_seed_up "${LOAD_CUSTOMERS:-1000}"; fi
fi

set +e
if ((launch)); then
  # Step N: the launch-tier run (k6 + 1,000 SSE + queue lag over SSH) instead of the gate.
  BASE_URL="$STAGING_URL" pnpm -s test:load:launch
  status=$?
  echo "test:load:launch exit ${status}; report in ${LOAD_OUT:-.artifacts/P2-16/load/}"
else
  pnpm -s gate:phase --part staging --out "${OUT:-.artifacts/P2-16/gate-staging}" "$@"
  status=$?
  echo "gate:phase --part staging exit ${status}; report in ${OUT:-.artifacts/P2-16/gate-staging}"
fi
set -e
exit "$status"
