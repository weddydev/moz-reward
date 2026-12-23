# Sourced by scripts/gate-staging-run.sh after scripts/lib/staging-load-seed.sh and staging-prompts.sh (it uses
# `load_ssh` and `staging_ask_enter`; P2-16 step N, H-83, security design check 7 Dec). Turns on the staging
# load-test IP exemption for this laptop's public IPv4 before a load run and off again at exit:
#   - the address is the one Cloudflare sees (`/cdn-cgi/trace` over IPv4, answered by Cloudflare's edge), i.e. what
#     the app gets as CF-Connecting-IP; k6 and sse-hold re-check it before sending load;
#   - `moz-deploy load-test-ip staging <a-b-c-d>` (root, over the operator's own SSH) writes the host's root-only env
#     file with an end 6 h ahead, recreates web-1/web-2 and confirms both carry it; nothing starts without that line;
#   - at exit `… off` removes it and confirms both replicas dropped it, then up to 80 paced shop lookups must meet
#     the app's own 429 (x-request-id + Retry-After; a Cloudflare page doesn't count): the limit is back.
# The basic-auth header for that check sits in a 0600 file under $HOME, deleted at once; never on a command line.
# A moz-deploy prune timer drops the exemption within 15 min of its end if this cleanup never runs; the app ignores
# it after the end anyway.

LOAD_IP=""
LOAD_IP_ON=0
LOAD_IP_CHECKS=80
LOAD_IP_GAP=0.4

load_ip_detect() { # prints this laptop's IPv4 as Cloudflare sees it
  curl -4 -fsS --max-time 15 "${STAGING_URL:?}/cdn-cgi/trace" | sed -n 's/^ip=//p' | head -n 1
}

load_ip_up() {
  local out host
  LOAD_IP="$(load_ip_detect)" || LOAD_IP=""
  if [[ ! "$LOAD_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
    echo "[load-ip] Cloudflare did not report an IPv4 address for this laptop; not starting" >&2
    return 1
  fi
  host="${STAGING_URL#https://}"
  host="${host%%/*}"
  echo "[load-ip] this laptop reaches staging from ${LOAD_IP} (IPv4)"
  echo "[load-ip] H-83: in Cloudflare → Security → WAF → Custom rules, add a Skip rule ending today:"
  echo "    (http.host eq \"${host}\" and ip.src eq ${LOAD_IP})"
  echo "  skipping the remaining custom rules, rate limiting rules and managed rules; check whether Bot Fight Mode is"
  echo "  on (tell Claude; never turn it off zone-wide)."
  # Hidden, and a pasted cookie is refused (scripts/lib/staging-prompts.sh, step K2).
  staging_ask_enter "[load-ip] Press Enter once the rule is on (nothing to paste; Ctrl+C stops and cleans up; Ctrl+Z is ignored): " || return 1
  LOAD_IP_ON=1
  echo "[load-ip] turning the exemption on (web-1 and web-2 restart one at a time)"
  # ssh joins its arguments into one remote shell string: only the dashed dotted quad checked above reaches it.
  out="$(load_ssh sudo moz-deploy load-test-ip staging "${LOAD_IP//./-}" 2>&1)" || true
  printf '%s\n' "$out" >&2
  if [[ "$out" != *"active on web-1, web-2 until "* ]]; then
    echo "[load-ip] the exemption is not active on both replicas; not starting the load" >&2
    return 1
  fi
  export LOAD_TEST_IP="$LOAD_IP"
}

# load_ip_limit_back: our own 429 within LOAD_IP_CHECKS paced lookups (the 60/min shop-lookup limit applies again).
# Paced: one lookup at most every LOAD_IP_GAP s (<= 25 per 10 s) stays under Cloudflare's planned `moz-shop-lookup`
# rule (H-46, RUNBOOK §17: 50 per 10 s per IP; not created yet), and the 61st still reaches the app well inside our
# 60 s window (61 x 0.4 s = 24.4 s + latency). Why H-88 run 2 saw no 429 is not known (KI-339): a 401 stops the
# check and a failure prints who answered (app, Cloudflare, other), so the next run names it.
load_ip_limit_back() {
  local hfile i head code pace rc=1 app=0 cf=0 other=0 auth=0 start=$SECONDS
  hfile="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && mktemp "$HOME/.cache/moz-staging/moz-auth-header.XXXXXX")"
  # It runs inside cleanup_all (Ctrl+C ignored, step K4); a run killed outright leaves the file to the next start.
  printf 'Authorization: Basic %s\n' "$(printf '%s:%s' "${STAGING_BASIC_AUTH_USER:?}" "${STAGING_BASIC_AUTH_PASSWORD:?}" | base64 | tr -d '\n')" >"$hfile"
  for ((i = 1; i <= LOAD_IP_CHECKS; i++)); do
    sleep "$LOAD_IP_GAP" &
    pace=$!
    head="$(curl -4 -s -o /dev/null -D - --max-time 10 -H @"$hfile" "${STAGING_URL:?}/s/ZZ0000" | tr -d '\r')" || true
    code=""
    [[ "$head" =~ ^HTTP/[0-9.]+\ ([0-9]{3}) ]] && code=${BASH_REMATCH[1]}
    if [[ $code == 401 ]]; then
      auth=1 # Caddy refused the basic auth: no lookup reaches the app.
    elif grep -qi '^x-request-id:' <<<"$head"; then
      if [[ $code == 429 ]] && grep -qi '^retry-after:' <<<"$head"; then rc=0; fi
      app=$((app + 1))
    elif [[ $code == 429 ]]; then
      cf=$((cf + 1)) # Cloudflare's own block: never counts as ours.
    else
      other=$((other + 1))
    fi
    wait "$pace" || true
    ((rc == 0 || auth)) && break
  done
  rm -f "$hfile"
  if ((rc == 0)); then
    echo "[load-ip] the shop-lookup limit answers 429 again after ${i} lookups"
  elif ((auth)); then
    echo "[load-ip] staging refused the basic auth (401): wrong user or password, so the check could not run; removal NOT VERIFIED" >&2
  else
    echo "[load-ip] no 429 from the app within ${LOAD_IP_CHECKS} lookups in $((SECONDS - start)) s (app answered ${app}, Cloudflare answered ${cf} itself, other/no answer ${other}): removal NOT VERIFIED" >&2
  fi
  return "$rc"
}

load_ip_cleanup() {
  ((LOAD_IP_ON)) || return 0
  local out
  echo "[load-ip] cleanup: turning the exemption off (web-1 and web-2 restart one at a time)"
  out="$(load_ssh sudo moz-deploy load-test-ip staging off 2>&1)" || true
  printf '%s\n' "$out" >&2
  if [[ "$out" != *"removed from web-1, web-2"* ]]; then
    echo "[load-ip] cleanup FAILED: ssh ${VPS_SSH_USER:-<you>}@${LOAD_HOST:-<VPS>} sudo moz-deploy load-test-ip staging off" >&2
    echo "[load-ip] run it again: bash scripts/gate-staging-run.sh --cleanup-only (the prune timer drops it within 15 min of its end)" >&2
    return 1
  fi
  if ((${STAGING_DOWN:-0})); then
    echo "[load-ip] limit check NOT VERIFIED: staging did not answer the preflight; run it again: bash scripts/gate-staging-run.sh --cleanup-only once staging answers" >&2
    return 1
  fi
  if ! load_ip_limit_back; then
    echo "[load-ip] cleanup FAILED: the limit check above; run it again: bash scripts/gate-staging-run.sh --cleanup-only" >&2
    return 1
  fi
  LOAD_IP_ON=0
  echo "[load-ip] removed. H-83: delete the Cloudflare skip rule now."
}
