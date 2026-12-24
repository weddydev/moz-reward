# shellcheck shell=bash
# The private folder both staging runs keep their short-lived secret files and lock in (P2-16 T security review LOW 3).

# staging_cache_dir → its path, once it is a real folder of this user that nobody else can open. A mode from an earlier
# time is put right; a link or someone else's folder is refused, not used.
staging_cache_dir() {
  local dir=$HOME/.cache/moz-staging
  (umask 077 && mkdir -p "$dir") || return 1
  if [[ -L $dir || ! -O $dir ]]; then
    echo "$dir must be your own folder, not a link: remove it, then run this again" >&2
    return 1
  fi
  chmod 700 "$dir" || return 1
  printf '%s\n' "$dir"
}
