#!/bin/bash
# TEMPORARY (T-34, removed after P6-01). The shop move, rehearsed end to end on this laptop with generated people:
# two complete stacks with their own keys, the real host script and CLI, a real encrypted backup and its restore
# (host.sh says what is real and what isn't; docs/plans/fu-B-p601tool.md §12 has the last results). About five minutes:
#   pnpm services:up && bash tests/rehearsal/shop-move/rehearse.sh
# Prints one line per proof and stops at the first that fails; everything it made is removed again (KEEP=1 leaves it).
# Not part of any gate: it needs Docker, gpg, user namespaces and ports 55431, 55432 and 59443.
set -Eeuo pipefail
[[ $(uname -s) == Linux ]] || { echo "Linux (or WSL2) only" >&2; exit 1; }
T=$(mktemp -d "${TMPDIR:-/tmp}/moz-rehearsal.XXXXXX")
# shellcheck source=host.sh
source "$(dirname "${BASH_SOURCE[0]}")/host.sh"

ALL=$T/all.log
LAST=$T/last.log
LOOK=$T/look
YES9=(yes yes yes yes yes yes yes yes yes)
STARTED=no

point() { printf '\n[%3ds] %s\n' "$SECONDS" "$*"; }
ok() { printf '  ok   %s\n' "$*"; }
bad() {
  printf '  FAIL %s\n' "$*" >&2
  [[ ! -s $LAST ]] || tail -25 "$LAST" | cut -c1-300 >&2
  exit 1
}
on_end() {
  local rc=$?
  trap - EXIT
  if [[ -n ${KEEP:-} ]]; then
    declare -p T HOST_PID S3_ROOT PG_IMAGE FPR >"$T/vars" 2>/dev/null || true
    echo "kept: $T" >&2
  elif [[ $STARTED == yes ]]; then
    set +e
    teardown
  else
    rm -rf "$T"
  fi
  exit "$rc"
}
trap on_end EXIT

# wants <exit code> <what it proves> <command…>
wants() {
  local code=$1 what=$2 rc=0
  shift 2
  "$@" </dev/null >"$LAST.raw" 2>&1 || rc=$?
  # A question and its answer end without a new line.
  tr -d '\r' <"$LAST.raw" | sed 's/\[yes\/no\] /[yes\/no]\n/g' >"$LAST"
  cat "$LAST" >>"$ALL"
  [[ $rc == "$code" ]] || bad "$what (exit $rc, not $code)"
  ok "$what"
}
said() { grep -qE -- "$1" "$LAST" || bad "it should say: $1"; }
same() { cmp -s "$2" "$3" || { (diff "$2" "$3" || true) | cut -c1-240 | head -20 >"$LAST"; bad "$1"; }; ok "$1"; }
is() { [[ $2 == "$3" ]] || bad "$1: '$2', not '$3'"; ok "$1"; }
no_role() { ! has_role || bad "the import role is there"; ok "no import role on production"; }
fact() { node -p "const f = JSON.parse(require('fs').readFileSync('$T/facts.json', 'utf8')); f.$1"; }
worker() { deploy "compose production $SHA ps -q --status running worker" 2>/dev/null | wc -l; }
unchanged() {
  rows production >"$LOOK/now"
  same "production's rows are what they were" "$LOOK/p0" "$LOOK/now"
}
# Only what the fixtures wrote about people, never the scripts' own words.
no_details() {
  node -e 'const fs = require("fs"); const f = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const all = process.argv.slice(2).map((p) => fs.readFileSync(p, "latin1")).join("\n");
    const hit = [...f.moved, ...f.leftOut].filter((s) => all.includes(Buffer.from(s, "utf8").toString("latin1")));
    process.exit(hit.length === 0 ? 0 : 1);' "$T/facts.json" "$@"
}
answers() { typed "${YES9[@]}" -- "$@"; }
digest() { sed -n 's/^expect //p' "$LAST"; }

seed() {
  local env
  for env in staging production; do
    people "$env" "seed-$env.steps.ts" >"$LAST" 2>&1 || bad "$env's people"
  done
  rows production >"$LOOK/p0"
  objects production >"$LOOK/o0"
  SHOPS=$(fact 'shops.join(",")')
  CODES=$(fact 'codes.join(",")')
  OBJECTOR=$(fact objector)
  ADMIN=$(fact admin)
  IDS="'${SHOPS//,/\',\'}'"
}
# Per membership: every balance, and the sums and counts behind it.
sums() {
  psql_as "$1" -A -t -c "SELECT m.id, m.shop_id, m.user_id, m.progress_gold, m.ingots_completed, m.gold_shortfall,
      m.purchase_count, m.tier, m.milestones_reached,
      (SELECT concat(count(*), ' ', sum(points)) FROM ledger_entries l WHERE l.membership_id = m.id),
      (SELECT concat(count(*), ' ', sum(r.number), ' ', md5(string_agg(r.number || r.data::text || r.created_at, '' ORDER BY r.number)))
         FROM receipts r WHERE r.membership_id = m.id),
      (SELECT concat(count(*), ' ', count(redeemed_at)) FROM rewards w WHERE w.membership_id = m.id)
    FROM memberships m WHERE m.shop_id IN ($IDS) ORDER BY 1"
}
new_export() {
  wants 0 "start: a new key" move start
  wants 0 "export: the sealed archive" answers export --shops "$CODES" --exclude-user "$OBJECTOR" --commit
}

# hold: production's ledger takes no insert until `let_go`; a backup still reads it.
hold() {
  psql_as production -c "BEGIN; LOCK TABLE ledger_entries IN SHARE MODE; SELECT pg_sleep(600)" >/dev/null 2>&1 &
  HOLDER=$!
}
let_go() {
  psql_as production -A -t -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
    WHERE query LIKE 'BEGIN; LOCK TABLE%' AND pid <> pg_backend_pid()" >/dev/null
  wait "$HOLDER" 2>/dev/null || true
}
# import_midway: a real import that has written most tables and waits for the ledger. Sets SCRIPT and IMPORTING.
import_midway() {
  local i n
  hold
  answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST" </dev/null >"$T/cut.log" 2>&1 &
  IMPORTING=$!
  for ((i = 0; i < 240; i++)); do
    n=$(psql_as production -A -t -c "SELECT count(*) FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query ILIKE '%insert%ledger_entries%'")
    [[ $n == 0 ]] || break
    kill -0 "$IMPORTING" 2>/dev/null || { cp "$T/cut.log" "$LAST"; bad "the import ended before it was cut off"; }
    sleep 0.5
  done
  [[ $n != 0 ]] || bad "the import never reached the ledger"
  SCRIPT=$(pgrep -f "^/bin/bash -p $T/sbin/moz-shop-move import" | head -1)
}

newest_dump() {
  mc "mc --insecure find s3/moz-backups-production --name '*moz*.gpg'" | sort | tail -1
}
# restore <object>: the plan's undo (§12), with the private key that a host never has.
restore() {
  deploy "compose production $SHA stop worker; psql_super production -d postgres -c 'DROP DATABASE moz WITH (FORCE)';
    run_bootstrap production '$T/var/moz/releases/production/$SHA/infra'" >/dev/null || return 1
  mc "mc --insecure cat $1" | gpg --homedir "$T/gnupg" --batch --quiet --decrypt |
    docker exec -i -u postgres moz-production-postgres-1 pg_restore --exit-on-error --single-transaction -d moz || return 1
  deploy "run_bootstrap production '$T/var/moz/releases/production/$SHA/infra'" >/dev/null
}
checks() {
  local n
  n=$(psql_as production -A -t -c "SELECT count(*) FROM drizzle.__drizzle_migrations")
  psql_as production -A -t -v expected_migrations="$n" <"$REPO/infra/backup/checks.sql"
}

# ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
point "setting up two stacks, a bucket and a backup key"
nothing_there
STARTED=yes
mkdir -p "$LOOK"
make_keys
install_scripts
start_host
make_images
start_bucket
{
  start_env staging
  start_env production
  start_caddy
} >"$LAST" 2>&1 || bad "the stacks didn't start"
seed
shape production >"$LOOK/shape0"
LAUNCH=$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)
ok "staging: $(wc -l < <(rows staging)) rows; production: $(wc -l <"$LOOK/p0") rows, $(wc -l <"$LOOK/o0") photo files"

point "1. Export and dry run"
wants 0 "export without --commit only counts" move export --shops "$CODES" --exclude-user "$OBJECTOR"
said 'as "Former member" 2'
wants 0 "start: a new key" move start
is "the key's folder is ramfs" "$(on_host stat -f -c %T "$T/run/moz-shop-move")" ramfs
wants 1 "no export of real data without a person at a terminal" move export --shops "$CODES" --commit
wants 0 "export: the sealed archive" answers export --shops "$CODES" --exclude-user "$OBJECTOR" --commit
is "archive and list are root's alone" "$(stat -c %a "$T"/var/moz/shop-move/{archive,list} | sort -u)" 600
wants 0 "dry run on production" answers dry-run --launch-at "$LAUNCH"
said 'dry run, nothing written'
cp "$LAST" "$T/dry.log"
DIGEST=$(digest)
unchanged
objects production | cmp -s - "$LOOK/o0" || bad "the dry run left files"
no_role
is "the worker still runs" "$(worker)" 1
wants 1 "sign-ins don't close before the import" typed yes -- close-sign-in --admin "$ADMIN" --commit
said 'nothing is imported yet'

point "2. Cut off midway: a TERM"
import_midway
kill -TERM "$SCRIPT"
if wait "$IMPORTING"; then bad "a cut-off import said it was fine"; fi
let_go
cp "$T/cut.log" "$LAST"
said "left: production's worker is stopped"
said 'left: the archive key is on ramfs'
no_role
is "no container of it is left" "$(docker ps -aq --filter name=moz-production-shop-move | wc -l)" 0
unchanged

point "3. Cut off midway: the power goes"
import_midway
kill -KILL "$SCRIPT"
pkill -KILL -f "$T/.*moz-production-shop-move" || true
docker kill moz-production-shop-move >/dev/null
stop_host
start_host
let_go
wait "$IMPORTING" 2>/dev/null || true
wants 0 "status after a reboot" move status
said 'left: the role moz_shop_import is still on production'
said "left: production's worker is stopped"
said 'but its key is gone'
unchanged
wants 1 "no import without the key" answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
wants 0 "finish clears it" move finish
no_role
is "the worker runs again" "$(worker)" 1
[[ ! -e $T/var/moz/shop-move/archive && ! -e $T/var/moz/shop-move/list ]] || bad "the archive or the list is still there"
wants 0 "clean-files looks" move clean-files --shops "$SHOPS"
wants 0 "clean-files takes the cut-off import's photos away" move clean-files --shops "$SHOPS" --commit
objects production >"$LOOK/now"
same "production's photo files are what they were" "$LOOK/o0" "$LOOK/now"

point "4. The import"
new_export
wants 0 "dry run" answers dry-run --launch-at "$LAUNCH"
DIGEST=$(digest)
GONE=$(psql_as staging -A -t -c "SELECT min(user_id::text) FROM memberships WHERE shop_id = ANY(ARRAY[$IDS]::uuid[]) AND user_id <> '$OBJECTOR'")
erased() { psql_as staging -c "SET session_replication_role = replica; UPDATE users SET erased_at = $1 WHERE id = '$GONE'"; }
erased "now()"
wants 1 "no import when someone was erased on staging since the export" \
  answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
said 'someone was erased or made a request'
erased NULL
unchanged
wants 0 "the real import" answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
said '^import: done'
cp "$LAST" "$T/import.log"
DUMP=$(newest_dump)
no_role
is "the worker is stopped until the sign-off" "$(worker)" 0
rows production >"$LOOK/p1"
[[ -z $(comm -23 "$LOOK/p0" "$LOOK/p1") ]] || bad "a row production had before is changed or gone"
ok "every row production had before is as it was"
objects production >"$LOOK/o1"
[[ -z $(comm -23 "$LOOK/o0" "$LOOK/o1") ]] || bad "a photo production had before is changed or gone"
is "photo files written, as counted" "$(comm -13 "$LOOK/o0" "$LOOK/o1" | wc -l)" "$(sed -n 's/^photo files //p' "$T/import.log")"
counts() { sed -n -E 's/^([a-z][A-Za-z]+) ([0-9]+)$/\1 \2/p' "$1" | sed -E 's/([A-Z])/_\L\1/g' | sort; }
comm -13 "$LOOK/p0" "$LOOK/p1" | cut -d'|' -f1 | sort | uniq -c | awk '{ print $2, $1 }' | sort >"$LOOK/delta"
grep -v ' 0$' < <(counts "$T/import.log") >"$LOOK/printed"
same "rows written per table are the import's own counts" "$LOOK/printed" "$LOOK/delta"
grep -v ' 0$' < <(counts "$T/dry.log") >"$LOOK/dry"
same "and the dry run's" "$LOOK/printed" "$LOOK/dry"
sums staging >"$LOOK/sums-staging"
sums production >"$LOOK/sums-production"
same "balances, ledger sums, receipts and rewards of $(wc -l <"$LOOK/sums-staging") memberships" "$LOOK/sums-staging" "$LOOK/sums-production"

point "5. After the import"
wants 0 "reconcile: nothing changed on staging" move reconcile
psql_as staging -c "SET session_replication_role = replica; UPDATE memberships SET muted = true WHERE user_id = '$(fact member.id)'"
wants 1 "reconcile names who changed something since" move reconcile
said "$(fact member.id) mute"
wants 0 "sign-ins close, the team's too" typed yes -- close-sign-in --admin "$ADMIN" --commit
is "on record before and after, with who ran it" "$(psql_as staging -A -t -c "SELECT string_agg(concat(meta->>'step', ' ', meta->>'operator'), ', ' ORDER BY at) FROM audit_logs WHERE action = 'shop.move_sign_in_closed'")" "start rehearser, end rehearser"
people production check-production.steps.ts --reporter=verbose >"$LAST" 2>&1 || bad "the people and the jobs on production"
sed -E 's/\x1b\[[0-9;]*m//g' "$LAST" | sed -nE 's/^ *✓ .* > (.*[^ ]) +[0-9]+.?ms$/  ok   \1/p' >"$T/people"
is "five checks of the people and the jobs" "$(wc -l <"$T/people")" 5
cat "$T/people"

point "6. The undo"
restore "$DUMP" >"$LAST" 2>&1 || bad "the restore"
ok "the backup of just before the import restores: pg_restore --exit-on-error --single-transaction"
unchanged
shape production >"$LOOK/now"
same "definitions, owners, grants and roles too" "$LOOK/shape0" "$LOOK/now"
checks >"$LAST" 2>&1 || bad "checks.sql on the restored database"
said '^all\|pass'
wants 0 "clean-files --commit" move clean-files --shops "$SHOPS" --commit
objects production >"$LOOK/now"
same "production's photo files are what they were" "$LOOK/o0" "$LOOK/now"

point "7. Again, then a repeat"
wants 0 "the same archive imports again after the undo" answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
said '^import: done'
rows production >"$LOOK/p2"
wants 0 "a repeat run" answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
said 'all already imported; nothing changed'
rows production >"$LOOK/now"
same "changes nothing" "$LOOK/p2" "$LOOK/now"
wants 1 "no start over an import that isn't signed off" move start
wants 1 "finish needs every change applied" typed no -- finish
wants 0 "finish" typed yes yes -- finish
said 'people of the moved shops can still sign in on staging'
is "the worker runs" "$(worker)" 1
no_role
[[ ! -e $T/var/moz/shop-move/archive ]] || bad "the archive is still there"
on_host test ! -e "$T/run/moz-shop-move" || bad "the key's folder is still there"
ok "no key, no archive"
wants 1 "no import without them" answers import --launch-at "$LAUNCH" --commit --expect "$DIGEST"
wants 1 "no new start while the list is needed" move start
said 'reconcile, then forget first'
wants 0 "forget" typed yes -- forget

point "8. A role left behind"
psql_as production <"$REPO/infra/postgres/shop-import-role.sql" >/dev/null
rc=0
checks >"$LAST" 2>&1 || rc=$?
[[ $rc != 0 ]] || bad "checks.sql passes with the role there"
said 'shop-import-role'
ok "checks.sql fails on it: $(grep -m1 'shop-import-role' "$LAST")"
deploy "'$T/sbin/moz-backup' run production" >"$LAST" 2>&1 || bad "a backup with the role there"
BAD_DUMP=$(newest_dump)
rc=0
restore "$BAD_DUMP" >"$LAST" 2>&1 || rc=$?
[[ $rc != 0 ]] || bad "a backup taken with the role restores"
ok "a backup taken while the role exists doesn't restore: $(grep -m1 -o 'role "moz_shop_import" does not exist' "$LAST")"
restore "$DUMP" >"$LAST" 2>&1 || bad "the good backup"
unchanged
psql_as production <"$REPO/infra/postgres/shop-import-role.sql" >/dev/null
cp "$T/var/moz/staging/release-current" "$T/was"
tr 0-9a-f 1-9a-f0 <"$T/was" >"$T/var/moz/staging/release-current"
wants 0 "finish clears a leftover role while the two environments run different releases" move finish
no_role
wants 1 "but no new start then" move start
said 'must run the same release'
cp "$T/was" "$T/var/moz/staging/release-current"
deploy "'$T/sbin/moz-backup' drill production" >"$LAST" 2>&1 || bad "the restore drill"
ok "the monthly restore drill passes"

point "9. What was printed and logged"
! no_details "$LOOK/p1" || bad "the search for details finds nothing, even in the database"
no_details "$ALL" || bad "a name, address or number was printed"
ok "$(wc -l <"$ALL") printed lines: no name, address or phone number"
for env in staging production; do docker logs "moz-$env-postgres-1" >"$T/pg-$env.log" 2>&1; done
no_details "$T"/pg-*.log || bad "a name, address or number is in Postgres's log"
ok "$(cat "$T"/pg-*.log | wc -l) lines of Postgres logs: none either"
! grep -rqlE 'O.Brien|people\.invalid' "$T/var" "$T/run" || bad "a plain file of the move is left"
ok "no plain file is left"
point "all of it passed"
