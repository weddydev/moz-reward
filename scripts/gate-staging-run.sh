#!/usr/bin/env bash
# P2-16 step M (human, 7 Dec 2026): run `pnpm gate:phase --part staging` from the operator's OWN terminal.
# Staging secrets never land in a file on the laptop (CLAUDE.md "Secrets"):
#   - staging basic auth is typed into hidden prompts and lives only in this process's environment;
#   - the admin session cookie is typed into a hidden prompt, written to a 0600 temp file, deleted at exit;
#   - the VPS SSH key is used through ssh-agent (the gate's ssh runs with BatchMode=yes).
# Before: Claude takes the freeze (`pnpm parallel staging freeze "P2-16 smoke"`); after: Claude opens it.
# Usage: see usage() below (`bash scripts/gate-staging-run.sh --help`).
# Optional env passed through: STAGING_URL (default https://staging.mozrewards.com), LOAD_TOKENS_FILE, SHOP_CODE,
# VUS, DURATION, OUT (report folder, default .artifacts/P2-16/gate-staging).
set -euo pipefail
cd "$(dirname "$0")/.."
# Step K4 (code review 7 Dec, MEDIUM 3; KI-341): Ctrl+Z would leave staging half-changed and a stopped run's EXIT
# trap alive, to clean up later under another run. Ignored here and, inherited, in every child.
trap '' TSTP

usage() {
  cat >&2 <<'EOF'
Usage: VPS_SSH_USER=<your VPS admin user> bash scripts/gate-staging-run.sh [--load-test-ip] [--load-seed] [gate:phase args]
       VPS_SSH_USER=<your VPS admin user> bash scripts/gate-staging-run.sh [--load-test-ip] --launch
       VPS_SSH_USER=<your VPS admin user> bash scripts/gate-staging-run.sh --cleanup-only
  --load-seed     seed the load-test data on staging and mint LOAD_CUSTOMERS (default 1,000) sessions first, so the
                  k6 smoke's signed-in flows run (scripts/lib/staging-load-seed.sh); removed again at the end.
  --load-test-ip  exempt this laptop's IPv4 from staging's per-IP public-read limits for the run (H-83: Cloudflare
                  skip rule prompt, moz-deploy on/off, removal checked; scripts/lib/staging-load-test-ip.sh).
  --launch        the launch-tier load test (pnpm test:load:launch) instead of the gate, with the load seed
                  (LOAD_CUSTOMERS default 5,000). Step N: --load-test-ip --launch; smoke re-run: --load-test-ip --load-seed.
  --cleanup-only  only the cleanup, after a run that was killed or whose cleanup failed: remove the load seed and its
                  backstop timer, turn the exemption off, check the limit is back (same first prompts, nothing else).
                  With staging down it still does all of it but the limit check (NOT VERIFIED, exit 1). It doesn't
                  ask first: check that no Deploy is running and take the staging freeze before you start it.
Ctrl+C stops the run and cleans up (about 2 min; Ctrl+C is ignored while it cleans up). Ctrl+Z is ignored.
One run at a time on this laptop (a lock under ~/.cache/moz-staging).
EOF
}

# Step K4 (review MEDIUM/LOW 5): every flag is checked before any prompt. What is left goes to gate:phase, so a
# misspelt or misplaced wrapper flag (it would reach the gate, or be lost) and extra args to --launch or
# --cleanup-only are refused.
load_seed=0
load_ip=0
launch=0
cleanup_only=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --load-seed) load_seed=1 ;;
    --load-test-ip) load_ip=1 ;;
    --launch) launch=1 load_seed=1 ;;
    --cleanup-only) cleanup_only=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) break ;;
  esac
  shift
done
for arg in "$@"; do
  case $arg in
    --load* | --launch* | --cleanup*)
      echo "Unknown or misplaced wrapper flag: $arg (the wrapper's own flags come first)" >&2
      usage
      exit 2
      ;;
  esac
done
if ((cleanup_only && (load_seed || load_ip || $# > 0))); then
  echo "--cleanup-only runs on its own (it cleans up both the seed and the exemption)" >&2
  usage
  exit 2
fi
if ((launch && $# > 0)); then
  echo "--launch takes no gate:phase args" >&2
  usage
  exit 2
fi

if [[ -z "${VPS_SSH_USER:-}" ]]; then
  echo "Set VPS_SSH_USER to your own VPS admin user (one of: $(ls infra/host/files/admins | sed 's/\.pub$//' | paste -sd' ' -)); never guess it (KI-132)." >&2
  exit 2
fi
# It ends up in ssh's arguments and the remote shell string: only a plain Unix user name (P2-16 T security review LOW 2).
[[ "$VPS_SSH_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || {
  echo "VPS_SSH_USER must be a user name (lower-case letters, digits, _ and -)" >&2
  exit 2
}
[[ -f infra/host/files/admins/$VPS_SSH_USER.pub ]] || {
  echo "$VPS_SSH_USER is no VPS admin user (infra/host/files/admins has: $(ls infra/host/files/admins | sed 's/\.pub$//' | paste -sd' ' -))" >&2
  exit 2
}
export VPS_SSH_USER
if ! ssh-add -l >/dev/null 2>&1; then
  echo 'No key in ssh-agent. Run: eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin   (then run this again in the same terminal)' >&2
  exit 2
fi

# shellcheck source=lib/staging-prompts.sh
source scripts/lib/staging-prompts.sh
export STAGING_URL="${STAGING_URL:-https://staging.mozrewards.com}"
default_user="$(sed -n 's/^BASIC_AUTH_USER=//p' infra/deploy/staging.env 2>/dev/null)" || default_user=""
[[ -n $default_user ]] || {
  echo "Can't read BASIC_AUTH_USER from infra/deploy/staging.env (run this from the repo, on a branch that has it)." >&2
  exit 2
}

# shellcheck source=lib/staging-cache-dir.sh
source scripts/lib/staging-cache-dir.sh
cookie_dir="$(staging_cache_dir)" || exit 2
# Step K4 (review MEDIUM 2; KI-341): one run at a time. The lock is held on fd 9 for the whole run, children included
# (a gate still running after its wrapper was killed keeps it), and a stopped run keeps it too. Taken before anything
# below deletes a file or asks a question, so a refused run changes nothing. The file stays (deleting it would let a
# third run lock a new file while a second still holds the old one).
command -v flock >/dev/null || {
  echo "flock not found (util-linux; macOS: brew install flock): it keeps two runs apart" >&2
  exit 2
}
run_lock="$cookie_dir/run.lock"
exec 9<>"$run_lock"
if ! flock -n 9; then
  exec 9>&-
  holders="$({ cat "$run_lock"; fuser "$run_lock" 2>/dev/null; } | tr -s ' \t' '\n\n' | grep -E '^[0-9]+$' | sort -un | paste -sd' ' -)" || holders=""
  echo "another gate-staging-run is running or suspended: ${holders:-pid unknown} — end it first (in its own terminal Ctrl+C ends it with its cleanup; or \`kill -KILL <pid>\`, which runs no cleanup, then \`VPS_SSH_USER=${VPS_SSH_USER} bash scripts/gate-staging-run.sh --cleanup-only\`). Nothing was changed." >&2
  exit 2
fi
printf '%s\n' "$$" >"$run_lock"
# A run killed outright (SIGKILL, crash) leaves its cookie file: clear old ones first (security review LOW, 7 Dec).
rm -f "$cookie_dir"/moz-admin-cookie.* "$cookie_dir"/moz-auth-header.*
ADMIN_COOKIE_FILE="$(umask 077 && mktemp "$cookie_dir/moz-admin-cookie.XXXXXX")"
trap 'rm -f "$ADMIN_COOKIE_FILE" "$cookie_dir"/moz-auth-header.*' EXIT

# Every prompt is hidden; a cookie pasted at the wrong one is dropped unused and asked again (step K2). Step K3:
# the user is staging's own (never echoed), and the preflight proves the password and the admin cookie with one
# request each before anything below changes staging; a wrong one is asked again (3 tries), never run through.
staging_ask_user "$default_user" || exit 2
export STAGING_BASIC_AUTH_USER
# P5-14: staging not answering is just when a cleanup is needed, and it goes over SSH; only its last check (the
# app's own 429) needs the site.
if ! staging_ask_password; then
  ((cleanup_only && STAGING_DOWN)) || exit 2
  echo "[cleanup-only] staging may be down because of a Deploy: check that no Deploy is running and take the staging freeze (pnpm parallel staging freeze \"load cleanup\"); if one was running, run --cleanup-only again after it" >&2
  echo "[cleanup-only] cleaning up over SSH anyway; the limit check needs the site and is skipped" >&2
fi
# The value goes straight into the 0600 file (never a variable of this script); an empty file = skipped. Not asked
# for --cleanup-only: the cleanup never reads the System page.
if ((!cleanup_only)); then staging_ask_admin_cookie "$ADMIN_COOKIE_FILE" || exit 2; fi
if [[ -s "$ADMIN_COOKIE_FILE" ]]; then
  export ADMIN_COOKIE_FILE
else
  rm -f "$ADMIN_COOKIE_FILE"
fi
if ((cleanup_only)); then
  load_seed=1
  load_ip=1
fi

# Exit: seed first (its token file lives in web-1's /tmp), then the exemption (it restarts web-1/web-2). A failed
# cleanup makes the run fail. Step K4 (review MEDIUM 4): a second Ctrl+C would cut the cleanup half-way, and so
# would closing the terminal (HUP), so INT, TERM and HUP are ignored from here on (children inherit it); every failed step names its exact command, and
# `--cleanup-only` redoes all of it.
cleanup_all() {
  local rc=0
  trap '' INT TERM HUP
  echo "[cleanup] cleaning up (about 2 min), Ctrl+C ignored until it ends" >&2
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
if ((cleanup_only)); then
  # The run that was cut off may have left any part of it: `remove` and `off` are safe when nothing is there. This
  # run holds the lock, so no other run's token file is in the cache.
  LOAD_IP_ON=1
  rm -f "$LOAD_CACHE"/moz-load-tokens.*
  echo "[cleanup-only] nothing else runs"
  exit 0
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
