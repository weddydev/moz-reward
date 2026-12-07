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

load_cleanup() {
  local rc=0
  [[ -n "${LOAD_TOKENS_FILE:-}" ]] && rm -f "$LOAD_TOKENS_FILE"
  echo "[load-seed] cleanup: token file (container), seed, backstop timer"
  load_ssh sudo docker exec "$LOAD_WEB" rm -f "$LOAD_REMOTE_FILE" || rc=1
  load_cli "$LOAD_WORKER" remove || rc=1
  load_ssh sudo systemctl stop "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
  ((rc == 0)) || echo "[load-seed] cleanup FAILED: run it again (the 6 h backstop timer still removes the seed)" >&2
  return "$rc"
}

load_seed_up() { # <customers>
  local customers=${1:-1000} dir
  echo "[load-seed] seed (worker container)"
  load_cli "$LOAD_WORKER" seed
  echo "[load-seed] backstop: remove in 6 h unless cleanup stops it"
  # A timer left by an earlier run would make systemd-run refuse the unit name.
  load_ssh sudo systemctl stop "$LOAD_BACKSTOP.timer" "$LOAD_BACKSTOP.service" 2>/dev/null || true
  load_ssh sudo systemd-run --on-active=6h "--unit=$LOAD_BACKSTOP" docker exec -e LOAD_SEED_ALLOWED=1 \
    "$LOAD_WORKER" node cli/load-seed.mjs remove
  echo "[load-seed] sessions for $customers customers (web container)"
  load_cli "$LOAD_WEB" sessions --out "$LOAD_REMOTE_FILE" --customers "$customers"
  # Under $HOME, not /run/user: Docker Desktop (WSL) must be able to mount it into the k6 container.
  dir="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && echo "$HOME/.cache/moz-staging")"
  LOAD_TOKENS_FILE="$(umask 077 && mktemp "$dir/moz-load-tokens.XXXXXX")"
  export LOAD_TOKENS_FILE
  load_ssh sudo docker exec "$LOAD_WEB" cat "$LOAD_REMOTE_FILE" >"$LOAD_TOKENS_FILE"
  [[ -s "$LOAD_TOKENS_FILE" ]] || { echo "[load-seed] the token file came back empty" >&2; return 1; }
  echo "[load-seed] token file copied (0600, deleted at exit)"
}
