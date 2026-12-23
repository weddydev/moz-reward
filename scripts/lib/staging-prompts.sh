# Sourced by scripts/gate-staging-run.sh (P2-16 step K2, 7 Dec). The operator's prompts, hard to misuse: at the H-88
# re-runs the admin session cookie was pasted at the visible basic-auth user prompt and at the "Press Enter" prompt,
# so it showed on screen. Every prompt here is hidden (`read -s`); one that gets something that looks like a session
# cookie or token, where none belongs, drops it unused, says so and asks again. Nothing here prints what was typed.
# Step K3 (H-88 run 4, 7 Dec: a typed basic-auth user was echoed, then the whole run went on against Caddy's 401):
# the user is staging's own (Enter or exactly it), and before anything changes staging one request proves the basic
# auth (re-ask the password on 401) and one proves the admin cookie (re-ask on a redirect to sign-in or 2FA). Their
# headers go to curl from a 0600 file under $HOME (`-H @file`, deleted at once), never a command line.

STAGING_COOKIE_NAME='__Host-moz.session_token' # src/server/auth/cookies.ts on https (staging)
STAGING_PROMPT_TRIES=3

# True for text that looks like a session cookie or token: a cookie name, a percent-escape (a signed cookie value
# carries %2F/%3D), or 24+ characters (no basic-auth user or confirmation is that long).
staging_looks_like_token() { # <text>
  local s=$1
  [[ ${#s} -ge 24 || $s == *%[0-9A-Fa-f][0-9A-Fa-f]* || $s == *session_token* ]]
}

staging_token_warning() { # <what the prompt wanted>
  echo "[prompt] That looked like the admin session cookie, not $1: it was NOT used and not shown. If it ever" \
    "showed on screen or in a chat, sign out of staging admin to revoke it." >&2
}

# Sets STAGING_BASIC_AUTH_USER to staging's user (infra/deploy/staging.env): Enter or exactly that name; anything
# else is dropped unused, never shown, and asked again (step K3: no other user exists on staging's Caddy).
staging_ask_user() { # <default>
  local default=$1 answer try
  # Step K4 (review LOW 7): without staging's user, Enter would mean an empty user and a run against Caddy's 401.
  if [[ -z $default ]]; then
    echo "[prompt] staging's basic-auth user is unknown: BASIC_AUTH_USER could not be read from infra/deploy/staging.env; stopping" >&2
    return 1
  fi
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    IFS= read -rsp "Staging basic-auth user (hidden; Enter for ${default}): " answer || return 1
    echo >&2
    if staging_looks_like_token "$answer"; then
      staging_token_warning "a user name"
      continue
    fi
    if [[ -n $answer && $answer != "$default" ]]; then
      echo "[prompt] Only the staging user ${default} works here (press Enter): what was typed was NOT used and not shown." >&2
      continue
    fi
    STAGING_BASIC_AUTH_USER=$default
    echo "[prompt] basic-auth user: ${default} (default)" >&2
    return 0
  done
  echo "[prompt] no user name after ${STAGING_PROMPT_TRIES} tries; stopping" >&2
  return 1
}

# A confirmation: Enter (hidden, so a mis-paste never shows).
staging_ask_enter() { # <prompt>
  local answer try
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    IFS= read -rsp "$1" answer || return 1
    echo >&2
    if staging_looks_like_token "$answer"; then
      staging_token_warning "an Enter press"
      continue
    fi
    return 0
  done
  echo "[prompt] no confirmation after ${STAGING_PROMPT_TRIES} tries; stopping" >&2
  return 1
}

# Writes `<STAGING_COOKIE_NAME>=<value>` to <file> (0600, made by the caller); leaves it empty on Enter (skip).
# Takes the bare value (or the same with the name in front); refuses a whole Cookie header or several cookies.
staging_ask_cookie() { # <file>
  local file=$1 answer try
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    IFS= read -rsp "Staging admin cookie: paste only the VALUE of ${STAGING_COOKIE_NAME} (browser DevTools → Application → Cookies → the staging site; hidden; Enter to skip the System page read): " answer || return 1
    echo >&2
    answer=${answer#"${STAGING_COOKIE_NAME}="}
    if [[ -z $answer ]]; then
      : >"$file"
      return 0
    fi
    if [[ $answer =~ [[:space:]\;] ]]; then
      echo "[prompt] Paste the one cookie value only (no spaces or ';'); that was not used." >&2
      continue
    fi
    printf '%s=%s\n' "$STAGING_COOKIE_NAME" "$answer" >"$file"
    return 0
  done
  echo "[prompt] no usable cookie value after ${STAGING_PROMPT_TRIES} tries; stopping" >&2
  return 1
}

# One request to staging through its basic auth (and the admin cookie in <cookie file>, if given), redirects not
# followed. Prints the status code and the Location's path (no query), e.g. `307 /staff/sign-in`; prints nothing
# when staging didn't answer. The headers sit in a 0600 file under $HOME for the one call (`-H @file`).
staging_probe() { # <path> [cookie file]
  local hfile head code loc
  # Step K4 (review LOW 7): `${…:?}` inside the header's command substitution would only blank it, not stop.
  if [[ -z ${STAGING_BASIC_AUTH_USER-} || -z ${STAGING_BASIC_AUTH_PASSWORD-} ]]; then
    echo "[preflight] no staging basic-auth user or password to send; not asking staging" >&2
    return 1
  fi
  hfile="$(umask 077 && mkdir -p "$HOME/.cache/moz-staging" && mktemp "$HOME/.cache/moz-staging/moz-auth-header.XXXXXX")" || return 1
  printf 'Authorization: Basic %s\n' "$(printf '%s:%s' "${STAGING_BASIC_AUTH_USER:?}" "${STAGING_BASIC_AUTH_PASSWORD:?}" | base64 | tr -d '\n')" >"$hfile"
  if [[ -n ${2-} ]]; then
    { printf 'Cookie: '; cat "$2"; } >>"$hfile"
  fi
  head="$(curl -s -o /dev/null -D - --max-time 15 -H @"$hfile" "${STAGING_URL:?}$1" | tr -d '\r')" || true
  rm -f "$hfile"
  [[ "$head" =~ ^HTTP/[0-9.]+\ ([0-9]{3}) ]] || return 0
  code=${BASH_REMATCH[1]}
  loc="$(sed -n 's/^[Ll]ocation: *//p' <<<"$head" | head -n 1)"
  loc=${loc%%\?*}
  [[ $loc == *://* ]] && loc="/${loc#*://*/}"
  printf '%s %s\n' "$code" "$loc"
}

staging_got() { # <probe output> → "HTTP 502" or "nothing" (no answer)
  if [[ -n $1 ]]; then echo "HTTP ${1%% *}"; else echo nothing; fi
}

# Sets and exports STAGING_BASIC_AUTH_PASSWORD once staging's basic auth takes it (a cheap app route behind Caddy's
# basic_auth; the health URLs skip it, infra/caddy/Caddyfile.staging). 401 → asked again (3 tries); anything else
# but 200 stops: nothing has touched staging yet, and STAGING_DOWN=1 says it wasn't the password (--cleanup-only
# then goes on over SSH).
STAGING_DOWN=0
staging_ask_password() {
  local try got
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    IFS= read -rsp "Staging basic-auth password (hidden): " STAGING_BASIC_AUTH_PASSWORD || return 1
    echo >&2
    if [[ -z $STAGING_BASIC_AUTH_PASSWORD ]]; then
      echo "[prompt] The staging basic-auth password is needed (password manager)." >&2
      continue
    fi
    export STAGING_BASIC_AUTH_PASSWORD
    got="$(staging_probe /manifest.webmanifest)"
    case ${got%% *} in
      200)
        echo "[preflight] basic auth accepted by staging" >&2
        return 0
        ;;
      401) echo "[preflight] staging refused the basic auth: wrong password (nothing was changed on staging)" >&2 ;;
      *)
        STAGING_DOWN=1
        echo "[preflight] staging answered $(staging_got "$got") to the basic-auth check: not starting (nothing was changed on staging)" >&2
        return 1
        ;;
    esac
  done
  echo "[preflight] no working password after ${STAGING_PROMPT_TRIES} tries; stopping (nothing was changed on staging)" >&2
  return 1
}

# The admin cookie prompt (staging_ask_cookie), then one read of /admin/system with it: 200 keeps it; a redirect to
# sign-in or 2FA, a 403 or anything else empties <file> and asks again (3 tries, then stop). Enter skips: the
# gate's System page read is then NOT VERIFIED. Needs a password that passed staging_ask_password.
staging_ask_admin_cookie() { # <file>
  local file=$1 try got
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    staging_ask_cookie "$file" || return 1
    if [[ ! -s $file ]]; then
      echo "[preflight] no admin cookie: the System page read will be NOT VERIFIED" >&2
      return 0
    fi
    got="$(staging_probe /admin/system "$file")"
    case $got in
      "200 "*)
        echo "[preflight] admin cookie accepted (System page answers 200)" >&2
        return 0
        ;;
      3??\ /staff/sign-in)
        echo "[preflight] the admin cookie isn't a valid admin session (signed out, expired, or older than 2 h): sign in again and paste the new value" >&2
        ;;
      3??\ /staff/security)
        echo "[preflight] that admin's two-factor sign-in (TOTP) isn't set up or done: finish it at /staff/security, then paste the new value" >&2
        ;;
      "403 "*) echo "[preflight] that account isn't an admin owner (403): sign in as the admin owner and paste its value" >&2 ;;
      *) echo "[preflight] the System page answered $(staging_got "$got") with that cookie; paste a fresh value or Enter to skip" >&2 ;;
    esac
    : >"$file"
  done
  echo "[preflight] no working admin cookie after ${STAGING_PROMPT_TRIES} tries; stopping (nothing was changed on staging)" >&2
  return 1
}
