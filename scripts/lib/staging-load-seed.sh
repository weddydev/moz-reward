# Sourced by scripts/gate-staging-run.sh (P2-16 steps M and N; DECISIONS 7 Dec "load seed per process").
# Seeds the load-test data on staging, mints its sessions and copies the token file to a 0600 file on this laptop,
# all over the operator's own SSH (ssh-agent, BatchMode). LOAD_SEED_ALLOWED=1 reaches only the one CLI process
# (`docker exec -e`), never staging's env files. A trap removes everything (laptop file, container file, seed,
# backstop timer); a one-shot host timer removes the seed after 6 h in case the trap never runs (security review
# 6 Dec, LOW). Nothing here prints a token, a cookie or an email: the CLI prints counts only and the token file
# travels from the container's stdout straight into the local file.

LOAD_HOST="$(sed -n 's/^  VPS_HOST: \([0-9.]*\)$/\1/p' .github/workflows/deploy.yml)"
LOAD_WEB=moz-staging-web-1-1
LOAD_WORKER=moz-staging-worker-1
LOAD_REMOTE_FILE=/tmp/moz-load-tokens.json
LOAD_BACKSTOP=moz-load-seed-backstop

load_ssh() {
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=infra/host/known_hosts \
    -o ConnectTimeout=20 -o ServerAliveInterval=30 -T "${VPS_SSH_USER:?}@${LOAD_HOST:?}" -- "$@"
}

load_cli() { # <container> <load-seed args...>
  local container=$1
  shift
  load_ssh sudo docker exec -e LOAD_SEED_ALLOWED=1 "$container" node cli/load-seed.mjs "$@"
}

# The token file this run made (never an operator's own LOAD_TOKENS_FILE: only this path is ever deleted).
LOAD_OWN_TOKENS=""
LOAD_CACHE="$HOME/.cache/moz-staging"

# Step K4 (code review 7 Dec, MEDIUM 4): a failed step says exactly what failed, as the command to run by hand.
load_failed() { # <remote command...>
  echo "[load-seed] cleanup FAILED: ssh ${VPS_SSH_USER:-<you>}@${LOAD_HOST} $*" >&2
}

load_cleanup() {
  local rc=0
  [[ -n "$LOAD_OWN_TOKENS" ]] && rm -f "$LOAD_OWN_TOKENS"
  echo "[load-seed] cleanup: token file (container), seed, backstop timer"
  load_ssh sudo docker exec "$LOAD_WEB" rm -f "$LOAD_REMOTE_FILE" ||
    { rc=1 && load_failed sudo docker exec "$LOAD_WEB" rm -f "$LOAD_REMOTE_FILE"; }
  load_cli "$LOAD_WORKER" remove ||
    { rc=1 && load_failed sudo docker exec -e LOAD_SEED_ALLOWED=1 "$LOAD_WORKER" node cli/load-seed.mjs remove; }
  if ((rc == 0)); then
    # The seed is gone: its backstop goes too (a waiting timer, or a failed service left loaded).
    load_ssh sudo systemctl stop "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
    load_ssh sudo systemctl reset-failed "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
  else
    # Keep the backstop: the seed and its sessions (refreshed to 30 days, KI-329) must still go (review 7 Dec).
    echo "[load-seed] cleanup FAILED: run it again: bash scripts/gate-staging-run.sh --cleanup-only (the 6 h backstop timer still removes the seed)" >&2
  fi
  return "$rc"
}

load_backstop_up() {
  echo "[load-seed] backstop: remove in 6 h unless cleanup stops it"
  # A unit left by an earlier run would make systemd-run refuse the name (security review K, LOW L1): a waiting
  # timer (stop) or a failed backstop service (a failed transient unit stays loaded until reset-failed). An elapsed
  # transient timer unloads itself, so moz-deploy's is-active check then sees it inactive. No --timer-property:
  # systemd 255's systemd-run can't set RemainAfterElapsed ("Unknown assignment", KI-338).
  load_ssh sudo systemctl stop "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
  load_ssh sudo systemctl reset-failed "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
  load_ssh sudo systemd-run --on-active=6h "--unit=$LOAD_BACKSTOP" docker exec -e LOAD_SEED_ALLOWED=1 \
    "$LOAD_WORKER" node cli/load-seed.mjs remove
}

# P3-14 criterion 4 (scripts/staging-fanout-run.sh): only the fan-out shop and its members, the same 6 h backstop armed first.
# No sessions: the fan-out CLI acts as the shop's owner inside the worker container.
load_fanout_up() { # <members>
  local members=${1-10000}
  # ssh joins its arguments into one remote shell string: only a plain number may reach it.
  [[ "$members" =~ ^[1-9][0-9]{0,4}$ ]] && ((members <= 10000)) || { echo "[load-seed] members must be 1-10000" >&2; return 2; }
  # The backstop first (security review L3): `remove` is safe on an empty seed, so the seed never exists without it.
  load_backstop_up
  echo "[load-seed] fan-out shop with $members members (worker container)"
  load_cli "$LOAD_WORKER" seed --fanout "$members"
}

load_seed_up() { # <customers>
  local customers=${1-1000}
  # ssh joins its arguments into one remote shell string: only a plain number may reach it.
  [[ "$customers" =~ ^[1-9][0-9]{0,3}$ ]] && ((customers <= 5000)) || { echo "[load-seed] customers must be 1-5000" >&2; return 2; }
  # A run killed outright (SIGKILL, crash) leaves its files: clear them before making new ones.
  (umask 077 && mkdir -p "$LOAD_CACHE")
  rm -f "$LOAD_CACHE"/moz-load-tokens.*
  echo "[load-seed] seed (worker container)"
  load_cli "$LOAD_WORKER" seed
  load_backstop_up
  # P3-14 step K: private offers for the scan shop's members to claim in the smoke (fails if none is delivered).
  echo "[load-seed] load offers (worker container)"
  load_cli "$LOAD_WORKER" offers
  echo "[load-seed] sessions for $customers customers (web container)"
  load_cli "$LOAD_WEB" sessions --out "$LOAD_REMOTE_FILE" --customers "$customers"
  # Under $HOME, not /run/user: Docker Desktop (WSL) must be able to mount it into the k6 container.
  LOAD_OWN_TOKENS="$(umask 077 && mktemp "$LOAD_CACHE/moz-load-tokens.XXXXXX")"
  load_ssh sudo docker exec "$LOAD_WEB" cat "$LOAD_REMOTE_FILE" >"$LOAD_OWN_TOKENS"
  [[ -s "$LOAD_OWN_TOKENS" ]] || { echo "[load-seed] the token file came back empty" >&2; return 1; }
  export LOAD_TOKENS_FILE="$LOAD_OWN_TOKENS"
  echo "[load-seed] token file copied (0600, deleted at exit)"
}
