#!/usr/bin/env bash
# CI: install Playwright browsers and their Ubuntu system packages so that a slow package mirror can't eat a job
# (KI-204). Same browsers, same packages as `playwright install --with-deps <browsers>`, split in two:
#   1. `playwright install <browsers>`: the browsers (usually from the ~/.cache/ms-playwright cache).
#   2. `playwright install-deps <browsers>`: the apt packages, each attempt under its own time limit; before a
#      retry, apt is switched off the runner's regional mirror (Azure's served a few KB/s on 4 and 7 Dec; the
#      8 Dec image names an EC2 one, us-west-2.ec2.archive.ubuntu.com) to archive.ubuntu.com, and any half-done
#      dpkg run is finished.
# Usage: scripts/ci/playwright-install.sh chromium [webkit ...]
# Knobs (tests and one-off tuning only): PW_CMD, APT_DIR, SUDO, PW_BROWSER_ATTEMPTS, PW_BROWSER_SECONDS,
# PW_DEPS_ATTEMPTS, PW_DEPS_SECONDS, PW_KILL_AFTER_SECONDS, PW_SKIP_APT_CLEANUP, PW_APT_CACHE.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <browser> [browser ...]" >&2
  exit 2
fi

PW_CMD="${PW_CMD:-pnpm exec playwright}"
APT_DIR="${APT_DIR:-/etc/apt}"
if [ -z "${SUDO+x}" ]; then
  if [ "$(id -u)" -eq 0 ]; then SUDO=""; else SUDO="sudo"; fi
fi
PW_BROWSER_ATTEMPTS="${PW_BROWSER_ATTEMPTS:-2}"
PW_BROWSER_SECONDS="${PW_BROWSER_SECONDS:-120}"
PW_DEPS_ATTEMPTS="${PW_DEPS_ATTEMPTS:-3}"
PW_DEPS_SECONDS="${PW_DEPS_SECONDS:-200}"
PW_KILL_AFTER_SECONDS="${PW_KILL_AFTER_SECONDS:-15}"
PW_APT_CACHE="${PW_APT_CACHE:-apt-cache}"

# Any regional mirror (<labels>.archive.ubuntu.com: azure., us-west-2.ec2., us., …), never archive.ubuntu.com
# itself (ERE; the label before ".archive" can't contain "/" or ":", so a bare archive.ubuntu.com URL never matches).
REGIONAL_MIRROR='[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.archive\.ubuntu\.com'
FALLBACK_MIRROR="archive.ubuntu.com"

log() { echo "[playwright-install] $*"; }

# Runs "$@" under a time limit; GNU timeout signals the whole process group (sudo relays it to apt-get).
limited() {
  local seconds="$1"
  shift
  timeout --kill-after="$PW_KILL_AFTER_SECONDS" "$seconds" "$@"
}

# apt options for every attempt: retry a dropped download, give up on a silent connection, wait for a lock
# a killed attempt may still hold instead of failing at once.
apt_options() {
  if [ -d "$APT_DIR/apt.conf.d" ]; then
    printf '%s\n' 'Acquire::Retries "3";' 'Acquire::http::Timeout "30";' 'Acquire::https::Timeout "30";' \
      'DPkg::Lock::Timeout "120";' | $SUDO tee "$APT_DIR/apt.conf.d/99moz-ci-retries" >/dev/null
  fi
}

# Switches off the runner image's Microsoft apt source: Playwright's packages all come from Ubuntu, but apt fails as a
# whole when any source does (packages.microsoft.com answered 403 on 16 Dec, all three attempts). A file that also
# names an Ubuntu host stays.
drop_vendor_sources() {
  local f
  for f in "$APT_DIR"/sources.list.d/*.list "$APT_DIR"/sources.list.d/*.sources; do
    [ -f "$f" ] || continue
    if grep -q 'packages\.microsoft\.com' "$f" && ! grep -q 'ubuntu\.com/' "$f"; then
      $SUDO mv "$f" "$f.disabled"
      log "apt source $(basename "$f") switched off (not needed here)"
    fi
  done
}

# Points apt at archive.ubuntu.com instead of the runner's regional mirror: the mirror list GitHub's images use
# (mirror+file:/etc/apt/apt-mirrors.txt) and any sources file (sources.list, *.list, deb822 *.sources) naming one.
switch_mirror() {
  local f
  local mirrors="$APT_DIR/apt-mirrors.txt"
  local -a files=()
  if [ -f "$mirrors" ] && grep -Eq "$REGIONAL_MIRROR" "$mirrors"; then files+=("$mirrors"); fi
  for f in "$APT_DIR/sources.list" "$APT_DIR"/sources.list.d/*.list "$APT_DIR"/sources.list.d/*.sources; do
    [ -f "$f" ] || continue
    if grep -Eq "$REGIONAL_MIRROR" "$f"; then files+=("$f"); fi
  done
  [ "${#files[@]}" -gt 0 ] || return 0
  local hosts
  hosts="$(grep -Eoh "$REGIONAL_MIRROR" "${files[@]}" | sort -u | paste -sd, - | sed 's/,/, /g')"
  for f in "${files[@]}"; do
    # The mirror list keeps its other entries when it has some (apt then uses them); otherwise each regional
    # host is rewritten in place, as in the sources files.
    if [ "$f" = "$mirrors" ] && grep -Ev "$REGIONAL_MIRROR" "$f" | grep -q '[^[:space:]]'; then
      $SUDO sed -E -i "/${REGIONAL_MIRROR}/d" "$f"
    else
      $SUDO sed -E -i "s#${REGIONAL_MIRROR}#${FALLBACK_MIRROR}#g" "$f"
    fi
  done
  log "apt switched from $hosts to $FALLBACK_MIRROR"
}

# Stops an apt-get a timed-out attempt left behind (timeout can't signal root's apt-get, and sudo doesn't relay a
# signal sent from its own process group), then finishes any half-done dpkg run. Never fails the step itself.
apt_cleanup() {
  if [ -n "${PW_SKIP_APT_CLEANUP:-}" ]; then return 0; fi
  if $SUDO pkill -TERM -x apt-get 2>/dev/null; then
    sleep 3
    $SUDO pkill -KILL -x apt-get 2>/dev/null || true
  fi
  if command -v dpkg >/dev/null 2>&1; then $SUDO dpkg --configure -a || true; fi
}

# shellcheck disable=SC2086 # PW_CMD is a command line on purpose ("pnpm exec playwright")
attempt_loop() {
  local what="$1" attempts="$2" seconds="$3" before_retry="$4"
  shift 4
  local i status
  for ((i = 1; i <= attempts; i++)); do
    if [ "$i" -gt 1 ] && [ -n "$before_retry" ]; then "$before_retry"; fi
    log "$what: attempt $i/$attempts (limit ${seconds}s)"
    status=0
    limited "$seconds" $PW_CMD "$@" || status=$?
    if [ "$status" -eq 0 ]; then
      log "$what: done"
      return 0
    fi
    if [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
      log "$what: attempt $i timed out after ${seconds}s"
    else
      log "$what: attempt $i failed (exit $status)"
    fi
  done
  log "$what: failed after $attempts attempts"
  return 1
}

# Before a retry, logs where apt fetches from: every sources file's URI lines and the head of `apt-cache policy`,
# so a log tells a broken runner from a stalled mirror (KI-204 recurred twice on 10 Dec; P4-A close). Log only:
# never fails the step, and limited like the attempts.
apt_diagnose() {
  local f
  log "apt sources before the retry:"
  for f in "$APT_DIR/apt-mirrors.txt" "$APT_DIR/sources.list" "$APT_DIR"/sources.list.d/*.list "$APT_DIR"/sources.list.d/*.sources; do
    [ -f "$f" ] || continue
    grep -E '^[[:space:]]*(deb|URIs:|[a-z]+:)' "$f" 2>/dev/null | sed "s#^#[playwright-install]   ${f#"$APT_DIR"/}: #" || true
  done
  if command -v "$PW_APT_CACHE" >/dev/null 2>&1; then
    log "apt-cache policy (head):"
    { limited 10 "$PW_APT_CACHE" policy 2>&1 || true; } | head -n 15 | sed 's/^/[playwright-install]   /' || true
  fi
}

retry_deps() {
  apt_diagnose
  apt_cleanup
  switch_mirror
}

attempt_loop "browsers ($*)" "$PW_BROWSER_ATTEMPTS" "$PW_BROWSER_SECONDS" "" install "$@"
apt_options
drop_vendor_sources
attempt_loop "system packages ($*)" "$PW_DEPS_ATTEMPTS" "$PW_DEPS_SECONDS" retry_deps install-deps "$@"
