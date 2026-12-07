# Sourced by scripts/gate-staging-run.sh (P2-16 step K2, 7 Dec). The operator's prompts, hard to misuse: at the H-88
# re-runs the admin session cookie was pasted at the visible basic-auth user prompt and at the "Press Enter" prompt,
# so it showed on screen. Every prompt here is hidden (`read -s`); one that gets something that looks like a session
# cookie or token, where none belongs, drops it unused, says so and asks again. Nothing here prints what was typed,
# except a basic-auth user name that passed the check.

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

# Sets STAGING_BASIC_AUTH_USER (the default on Enter). Hidden, then the accepted name is shown.
staging_ask_user() { # <default>
  local default=$1 answer try
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    read -rsp "Staging basic-auth user (hidden; Enter for ${default}): " answer || return 1
    echo >&2
    if staging_looks_like_token "$answer"; then
      staging_token_warning "a user name"
      continue
    fi
    STAGING_BASIC_AUTH_USER=${answer:-$default}
    echo "[prompt] basic-auth user: ${STAGING_BASIC_AUTH_USER}" >&2
    return 0
  done
  echo "[prompt] no user name after ${STAGING_PROMPT_TRIES} tries; stopping" >&2
  return 1
}

# A confirmation: Enter (hidden, so a mis-paste never shows).
staging_ask_enter() { # <prompt>
  local answer try
  for ((try = 1; try <= STAGING_PROMPT_TRIES; try++)); do
    read -rsp "$1" answer || return 1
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
    read -rsp "Staging admin cookie: paste only the VALUE of ${STAGING_COOKIE_NAME} (browser DevTools → Application → Cookies → the staging site; hidden; Enter to skip the System page read): " answer || return 1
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
