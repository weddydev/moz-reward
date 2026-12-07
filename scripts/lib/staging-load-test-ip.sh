# Sourced by scripts/gate-staging-run.sh after scripts/lib/staging-load-seed.sh (it uses `load_ssh`; P2-16 step N,
# H-83, security design check 7 Dec). Turns on the staging load-test IP exemption for this laptop's public IPv4
# before a load run and off again at exit:
#   - the address is the one Cloudflare sees (`/cdn-cgi/trace` over IPv4, answered by Cloudflare's edge), i.e. what
#     the app gets as CF-Connecting-IP; k6 and sse-hold re-check it before sending load;
#   - `moz-deploy load-test-ip staging <a-b-c-d>` (root, over the operator's own SSH) writes the host's root-only env
#     file with an end 6 h ahead, recreates web-1/web-2 and confirms both carry it; nothing starts without that line;
#   - at exit `… off` removes it and confirms both replicas dropped it, then up to 80 shop lookups in a few seconds
#     must meet the app's own 429 (x-request-id + Retry-After; a Cloudflare page doesn't count): the limit is back.
# The basic-auth header for that check sits in a 0600 file under $HOME, deleted at once; never on a command line.
# A moz-deploy prune timer drops the exemption within 15 min of its end if this cleanup never runs; the app ignores
# it after the end anyway.

LOAD_IP=""
LOAD_IP_ON=0
LOAD_IP_CHECKS=80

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
  read -rp "[load-ip] Press Enter once the rule is on (Ctrl-C stops here): " _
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

# load_ip_limit_back: our own 429 within LOAD_IP_CHECKS quick lookups (the 60/min shop-lookup limit applies again).
load_ip_limit_back() {
  local hfile i head rc=1
  hfile="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && mktemp "$HOME/.cache/moz-staging/moz-auth-header.XXXXXX")"
  # Ctrl-C mid-loop: the wrapper's exit (cleanup_all) and its next start remove any header file left (review LOW 5).
  printf 'Authorization: Basic %s\n' "$(printf '%s:%s' "${STAGING_BASIC_AUTH_USER:?}" "${STAGING_BASIC_AUTH_PASSWORD:?}" | base64 | tr -d '\n')" >"$hfile"
  for ((i = 1; i <= LOAD_IP_CHECKS; i++)); do
    head="$(curl -4 -s -o /dev/null -D - --max-time 10 -H @"$hfile" "${STAGING_URL:?}/s/ZZ0000" | tr -d '\r')" || true
    if [[ "$head" =~ ^HTTP/[0-9.]+\ 429 ]] && grep -qi '^x-request-id:' <<<"$head" && grep -qi '^retry-after:' <<<"$head"; then
      rc=0
      break
    fi
  done
  rm -f "$hfile"
  if ((rc == 0)); then
    echo "[load-ip] the shop-lookup limit answers 429 again after ${i} lookups"
  else
    echo "[load-ip] no 429 from the app within ${LOAD_IP_CHECKS} lookups: removal NOT VERIFIED" >&2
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
    echo "[load-ip] cleanup FAILED: run it again (ssh <you>@<VPS> sudo moz-deploy load-test-ip staging off); the prune timer drops it within 15 min of its end" >&2
    return 1
  fi
  load_ip_limit_back || return 1
  LOAD_IP_ON=0
  echo "[load-ip] removed. H-83: delete the Cloudflare skip rule now."
}
