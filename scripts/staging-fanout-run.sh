#!/usr/bin/env bash
# P3-14 criterion 4 (RUNBOOK "Announcement fan-out 10k"): one announcement fanned out to FANOUT_MEMBERS (default
# 10,000) seeded members of the load fan-out shop on staging, timed against 10 min, run from the operator's OWN
# terminal. SSH only (ssh-agent, BatchMode, the repo's pinned host key): no HTTP, no staging password, no cookie.
#   1. seed the fan-out shop (worker container, `load-seed seed --fanout N`) + the 6 h host backstop that removes it;
#   2. `load-seed fanout` (worker container): sends as the shop's owner through the real service, then polls
#      read-only until it is over (15 min hard stop) and prints PASS/FAIL, inbox rows, push jobs, email outbox rows;
#   3. at exit, always: `load-seed remove` and the backstop stopped (kept when the remove fails).
# Ctrl+C or a dropped SSH link: the remote poll may keep running up to 15 min and the remove may fail; the 6 h backstop
# then removes the seed, or run `bash scripts/gate-staging-run.sh --cleanup-only` (RUNBOOK §37).
# Before: Claude takes the freeze (`pnpm parallel staging freeze "P3-14 fan-out"`); after: Claude opens it.
# Usage: VPS_SSH_USER=<your VPS admin user> [FANOUT_MEMBERS=10000] bash scripts/staging-fanout-run.sh
# Exit: the fan-out's (0 PASS, 1 FAIL), or 1 when the cleanup failed; 2 refused before anything changed.
set -euo pipefail
cd "$(dirname "$0")/.."
# As gate-staging-run.sh (KI-341): Ctrl+Z would leave the seed behind under a stopped run's EXIT trap.
trap '' TSTP

case "${1-}" in
  "") ;;
  -h | --help)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2
    exit 0
    ;;
  *)
    echo "staging-fanout-run takes no arguments (FANOUT_MEMBERS sets the size)" >&2
    exit 2
    ;;
esac
members="${FANOUT_MEMBERS:-10000}"
[[ "$members" =~ ^[1-9][0-9]{0,4}$ ]] && ((members <= 10000)) || {
  echo "FANOUT_MEMBERS must be 1-10000" >&2
  exit 2
}
if [[ -z "${VPS_SSH_USER:-}" ]]; then
  echo "Set VPS_SSH_USER to your own VPS admin user (one of: $(ls infra/host/files/admins | sed 's/\.pub$//' | paste -sd' ' -)); never guess it (KI-132)." >&2
  exit 2
fi
# It ends up in ssh's argv and the remote shell string: only a plain Unix user name (security review L5).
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

# One staging run at a time on this laptop: the same lock as gate-staging-run.sh (its cleanup would remove this seed).
command -v flock >/dev/null || {
  echo "flock not found (util-linux; macOS: brew install flock): it keeps two runs apart" >&2
  exit 2
}
# shellcheck source=lib/staging-cache-dir.sh
source scripts/lib/staging-cache-dir.sh
cache="$(staging_cache_dir)" || exit 2
run_lock="$cache/run.lock"
exec 9<>"$run_lock"
if ! flock -n 9; then
  exec 9>&-
  echo "another staging run (gate-staging-run or staging-fanout-run) holds $run_lock: end it first. Nothing was changed." >&2
  exit 2
fi
printf '%s\n' "$$" >"$run_lock"

# shellcheck source=lib/staging-load-seed.sh
source scripts/lib/staging-load-seed.sh
fanout_cleanup() {
  trap '' INT TERM HUP
  echo "[cleanup] removing the load seed (about 1 min), Ctrl+C ignored until it ends" >&2
  load_cleanup
}
trap 'st=$?; fanout_cleanup || { ((st)) || st=1; }; exit "$st"' EXIT

load_fanout_up "$members"
set +e
load_cli "$LOAD_WORKER" fanout
status=$?
set -e
echo "load-seed fanout exit ${status} (0 PASS, 1 FAIL)"
exit "$status"
