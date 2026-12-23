#!/bin/bash
# TEMPORARY (T-34, removed after P6-01). A throwaway "VPS" for tests/rehearsal/shop-move/rehearse.sh: two complete
# stacks from infra/compose (the real Postgres image and settings, the real Redis pairs, production's real Caddy in
# maintenance), each with its own generated passwords and keys, beside one MinIO that plays R2.
#
# What is real: infra/host/{moz-deploy,moz-backup,moz-shop-move}, started as programs, with Compose, Docker, Postgres,
# gpg, the bundled CLI, a ramfs mount and root checks. What isn't:
#   - the fixed paths (/etc/moz, /var/lib/moz, /run/…) lie under one temporary folder: `sed` in installed copies;
#   - "root" is this user inside a user namespace (`unshare -Ur`), so nothing on the laptop is changed and no sudo is
#     needed; file owners other than root become this user;
#   - the backup key and the bucket's address are the rehearsal's own;
#   - the image holds the real cli/shop-move.mjs and cli/migrate.mjs, but its web server and worker only wait: with a
#     real worker, made-up provider keys would be tried against real providers.
# Sourced, never run. Needs Docker, gpg, unshare; uses only containers, networks and volumes named moz-staging-*,
# moz-production-* and moz-rehearsal-*, and refuses to start when one is there already.

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
# shellcheck disable=SC2034 # read as PG_PORT_<env>
PG_PORT_staging=55431
# shellcheck disable=SC2034
PG_PORT_production=55432
S3_PORT=59443
MINIO=moz-rehearsal-minio
MINIO_IMAGE=$(sed -n 's/^ *image: \(cgr.dev\/chainguard\/minio@.*\)$/\1/p' "$REPO/infra/docker-compose.dev.yml")
NODE_IMAGE=$(sed -n 's/^FROM \(node:[^ ]*\) AS node$/\1/p' "$REPO/Dockerfile")
SHA=$(git -C "$REPO" rev-parse HEAD)

say() { printf '\n== %s\n' "$*"; }
fail() {
  printf 'REHEARSAL FAILED: %s\n' "$*" >&2
  exit 1
}
random_hex() { openssl rand -hex "$1"; }
random_key() { openssl rand -base64 32; }

ours() {
  docker ps -a --format '{{.Names}}'
  docker volume ls --format '{{.Name}}'
  docker network ls --format '{{.Name}}'
}
nothing_there() {
  ! ours | grep -E '^moz-(staging|production|rehearsal)[-_]' || fail "something of that name is already there: look at it first"
}

# ── The host's files ─────────────────────────────────────────────────────────────────────────────────────────
install_scripts() {
  local f
  mkdir -p "$T"/{sbin,bin,home,systemd,run/lock,etc/moz/backup,var/moz}
  for f in moz-deploy moz-backup moz-shop-move; do
    sed -E \
      -e "s#/etc/moz#$T/etc/moz#g; s#/var/lib/moz#$T/var/moz#g; s#/run/lock#$T/run/lock#g" \
      -e "s#/run/moz-shop-move#$T/run/moz-shop-move#g; s#/usr/local/sbin/moz-backup#$T/sbin/moz-backup#g" \
      -e "s#/etc/systemd/system#$T/systemd#g; s#HOME=/root#HOME=$T/home#g" \
      -e "s#^readonly SAFE_PATH=#readonly SAFE_PATH=$T/bin:#" \
      -e "s#-o (root|65534) -g (999|1000)#-o root -g root#; s#root:999#root:root#g" \
      -e "s#make_dir 0700 1000:1000#make_dir 0700 root:root#" \
      -e "s#^(readonly )?(PUBKEY_FPR|BACKUP_KEY_FPR)=.*#\1\2=$FPR#" \
      -e "s#^(readonly )?R2_REGION=.*#\1R2_REGION=us-east-1#" \
      -e "s#^(readonly )?R2_ENDPOINT_RE=.*#\1R2_ENDPOINT_RE='^https://127\\\\.0\\\\.0\\\\.1:$S3_PORT\$'#" \
      "$REPO/infra/host/$f" >"$T/sbin/$f"
    chmod 0755 "$T/sbin/$f"
  done
  # init-env enables its timers: there is no systemd here.
  printf '#!/bin/sh\nexit 0\n' >"$T/bin/systemctl"
  chmod 0755 "$T/bin/systemctl"
  touch "$T"/systemd/{moz-backup@,moz-basebackup@,moz-synthetic@}.timer
  # curl (moz-backup) trusts the rehearsal's bucket.
  printf 'cacert = "%s"\n' "$T/s3/ca.crt" >"$T/home/.curlrc"
}

make_keys() {
  mkdir -m 0700 "$T/gnupg"
  gpg --homedir "$T/gnupg" --batch --quiet --pinentry-mode loopback --passphrase '' \
    --quick-gen-key 'Rehearsal backup <backup@rehearsal.invalid>' default default never 2>/dev/null
  FPR=$(gpg --homedir "$T/gnupg" --with-colons --list-keys 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }')
  mkdir -p "$T/etc/moz/backup" "$T/s3"
  gpg --homedir "$T/gnupg" --armor --export "$FPR" >"$T/etc/moz/backup/public.asc"
  openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 2 -subj "/CN=rehearsal bucket" \
    -addext "subjectAltName=DNS:minio,IP:127.0.0.1" -keyout "$T/s3/private.key" -out "$T/s3/public.crt" 2>/dev/null
  cp "$T/s3/public.crt" "$T/s3/ca.crt"
  chmod 0755 "$T/s3"
  chmod 0644 "$T"/s3/*
}

# One long-lived user and mount namespace, so the ramfs stays mounted between commands as it does on the host.
# `reboot_host` ends it: the key is gone, the files and containers aren't.
start_host() {
  unshare -Urm sleep infinity &
  HOST_PID=$!
  sleep 0.3
}
on_host() { nsenter --preserve-credentials -U -m -t "$HOST_PID" "$@"; }
stop_host() {
  [[ -z ${HOST_PID:-} ]] || { kill "$HOST_PID" 2>/dev/null; wait "$HOST_PID" 2>/dev/null; } || true
  HOST_PID=""
}
# deploy <bash>: moz-deploy's own functions, on the host. The path first: the stub systemctl, never the laptop's.
deploy() { on_host /usr/bin/env "PATH=$T/bin:$PATH" /bin/bash -c "source '$T/sbin/moz-deploy'; $1"; }

# ── Images ───────────────────────────────────────────────────────────────────────────────────────────────────
make_images() {
  local env d=$T/image store=$REPO/node_modules/.pnpm p
  mkdir -p "$d/cli" "$d/modules/.pnpm"
  (cd "$REPO" && for p in shop-move migrate; do
    pnpm exec tsx -e "import { bundleOne, CLI_ENTRIES } from './scripts/bundle-cli.ts';
      void bundleOne(CLI_ENTRIES['$p'], '$d/cli/$p.mjs');"
  done)
  echo 'setInterval(() => {}, 60_000); process.on("SIGTERM", () => process.exit(0));' >"$d/cli/worker.mjs"
  # The bundles' native packages, as pnpm lays them out (the real image takes them from Next's standalone output).
  for p in "$store"/{sharp@,@img+,@node-rs+argon2,detect-libc@,semver@7}*; do cp -a "$p" "$d/modules/.pnpm/"; done
  cp -a "$REPO/node_modules/sharp" "$d/modules/"
  mkdir -p "$d/modules/@node-rs" "$d/infra/backup"
  cp -a "$REPO/node_modules/@node-rs/argon2" "$d/modules/@node-rs/"
  cp -a "$REPO/drizzle" "$d/drizzle"
  cp -a "$REPO"/infra/{caddy,compose,postgres,redis} "$d/infra/"
  cp "$REPO/infra/backup/checks.sql" "$d/infra/backup/"
  cat >"$d/Dockerfile" <<EOF
FROM $NODE_IMAGE
ARG APP_ENV
ENV APP_ENV=\$APP_ENV NODE_ENV=production
WORKDIR /app
COPY modules ./node_modules
COPY drizzle ./drizzle
COPY infra ./infra
COPY cli ./cli
USER node
CMD ["node", "cli/worker.mjs"]
EOF
  for env in staging production; do
    docker build -q --build-arg "APP_ENV=$env" -t "moz-rewards-$env:$SHA" "$d" >/dev/null
  done
  PG_IMAGE=$(deploy "pg_image '$REPO/infra'")
  PG_IMAGE_WAS=$(docker images -q "$PG_IMAGE")
  deploy "ensure_pg_image '$REPO/infra'"
}

# ── The bucket ───────────────────────────────────────────────────────────────────────────────────────────────
mc() { docker exec -i "$MINIO" sh -c "export MC_CONFIG_DIR=/tmp/.mc MC_HOST_s3=https://root:$S3_ROOT@127.0.0.1:9000; $1"; }
start_bucket() {
  local i
  S3_ROOT=$(random_hex 16)
  docker run -d --name "$MINIO" -p "127.0.0.1:$S3_PORT:9000" -v "$T/s3:/certs:ro" -e MINIO_ROOT_USER=root \
    -e "MINIO_ROOT_PASSWORD=$S3_ROOT" "$MINIO_IMAGE" server /data --certs-dir /certs >/dev/null
  for ((i = 0; i < 60; i++)); do
    curl -sf --cacert "$T/s3/ca.crt" "https://127.0.0.1:$S3_PORT/minio/health/live" && break
    sleep 0.5
  done
  BACKUP_ID=$(random_hex 16)
  BACKUP_SECRET=$(random_hex 32)
  # The backup token may list and write, as in tests/integration/backup-pipeline.test.ts.
  mc 'cat >/tmp/policy.json' <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:ListBucket"],"Resource":["arn:aws:s3:::moz-backups-production"]},
 {"Effect":"Allow","Action":["s3:PutObject"],"Resource":["arn:aws:s3:::moz-backups-production/*"]}]}
EOF
  mc "mc --insecure mb s3/staging-public s3/staging-private s3/production-public s3/production-private s3/moz-backups-production &&
    mc --insecure admin user add s3 $BACKUP_ID $BACKUP_SECRET &&
    mc --insecure admin policy create s3 backup /tmp/policy.json &&
    mc --insecure admin policy attach s3 backup --user $BACKUP_ID" >/dev/null
}
# objects <env>: every photo, with its size and hash.
objects() { mc "mc --insecure ls --recursive --json s3/$1-public" |
  node -e 'for (const l of require("node:fs").readFileSync(0, "utf8").trim().split("\n").filter(Boolean)) {
    const o = JSON.parse(l); console.log(o.key, o.size, o.etag); }' | sort; }

# ── One environment ──────────────────────────────────────────────────────────────────────────────────────────
worker_settings() {
  local env=$1 vapid
  vapid=$(node -e 'const e = require("node:crypto").createECDH("prime256v1"); e.generateKeys();
    console.log("VAPID_PUBLIC_KEY=" + e.getPublicKey("base64url") + "\nVAPID_PRIVATE_KEY=" + e.getPrivateKey().toString("base64url").padStart(43, "A"));')
  cat <<EOF
APP_URL=https://$env.rehearsal.invalid
REDIS_KEY_PREFIX=$env:
TRUSTED_PROXY=cloudflare
EMAIL_PROVIDER=resend
EMAIL_FALLBACK_PROVIDER=brevo
EMAIL_FROM=Rehearsal <rehearsal@rehearsal.invalid>
EMAIL_API_KEY=$(random_hex 16)
EMAIL_FALLBACK_API_KEY=$(random_hex 16)
ALERT_EMAILS=alerts@rehearsal.invalid
TURNSTILE_SECRET_KEY=$(random_hex 16)
AUTH_SECRET=$(random_hex 32)
DATA_ENCRYPTION_KEY=$(random_key)
BLIND_INDEX_KEY=$(random_key)
MEMBER_QR_SIGNING_KEY=$(random_key)
$vapid
VAPID_SUBJECT=https://$env.rehearsal.invalid
S3_ENDPOINT=https://minio:9000
S3_REGION=us-east-1
S3_FORCE_PATH_STYLE=true
S3_BUCKET=$env-public
S3_PRIVATE_BUCKET=$env-private
S3_ACCESS_KEY_ID=root
S3_SECRET_ACCESS_KEY=$S3_ROOT
S3_PUBLIC_BASE_URL=https://cdn.$env.rehearsal.invalid
EOF
  if [[ $env == production ]]; then
    printf 'SECURITY_CONTACT=mailto:security@rehearsal.invalid\nSECURITY_TXT_EXPIRES=2027-12-01T00:00:00Z\n'
  fi
}

start_env() {
  local env=$1 port=PG_PORT_$1 etc=$T/etc/moz/$1 data=$T/var/moz/$1 rel=$T/var/moz/releases/$1/$SHA
  deploy "cmd_init_env $env" 2>/dev/null
  cat "$T/s3/ca.crt" >>"$etc/tls/ca.crt"
  worker_settings "$env" | deploy "cmd_write_env $env worker" 2>/dev/null
  # Compose wants the files of Caddy's neighbours too, which never start here.
  : >"$etc/env/web.env"
  : >"$etc/env/umami.env"
  # The deploy's own order: the release's files from the image, Postgres, bootstrap, owner, migrations, bootstrap.
  deploy "release_infra $env $SHA" >/dev/null
  { cat "$REPO/infra/postgres/pg_hba.conf"; echo; } | sed "1i host moz rehearsal,moz_app,moz_auth,moz_worker 0.0.0.0/0 scram-sha-256" >"$T/pg_hba.conf"
  chmod 0644 "$T/pg_hba.conf"
  # The containers' own users read these; the folder above is closed to everybody else.
  chmod -R a+rX "$etc/tls" "$etc/postgres" "$etc/walg" "$etc/backup-lever" "$etc/redis-queue" "$etc/redis-cache"
  chmod 0777 "$data/caddy-logs"
  # Only here: a port for the fixtures and checks, and a superuser that may use it.
  cat >"$T/$env.yml" <<EOF
services:
  postgres:
    ports: ["127.0.0.1:${!port}:5432"]
    volumes: ["$T/pg_hba.conf:/etc/postgresql/pg_hba.conf:ro"]
EOF
  deploy "compose $env $SHA -f '$T/$env.yml' up -d --wait postgres redis-queue redis-cache"
  deploy "OWNER_PASSWORD=$(random_hex 16); run_bootstrap $env '$rel/infra'; set_owner_password $env; run_migrations $env $SHA; run_bootstrap $env '$rel/infra'" >"$T/migrate-$env.log" 2>&1 ||
    fail "$env's database: $(tail -3 "$T/migrate-$env.log")"
  psql_as "$env" -c "CREATE ROLE rehearsal SUPERUSER LOGIN PASSWORD '$(rehearsal_password "$env")'"
  echo "$SHA" >"$data/release-current"
  echo "$SHA" >"$data/release-history"
  deploy "compose $env $SHA up -d --no-deps worker"
  docker network connect --alias minio "moz-${env}_egress" "$MINIO"
}
start_caddy() {
  printf 'APP_HOST=production.rehearsal.invalid\nUMAMI_HOST=stats.rehearsal.invalid\nMAINTENANCE=on\n' |
    deploy "cmd_write_env production caddy" 2>/dev/null
  deploy "compose production $SHA up -d --no-deps caddy"
  printf 'R2_ENDPOINT=https://127.0.0.1:%s\nR2_ACCESS_KEY_ID=%s\nR2_SECRET_ACCESS_KEY=%s\n' "$S3_PORT" "$BACKUP_ID" "$BACKUP_SECRET" |
    deploy "cmd_write_env production backup" 2>/dev/null
  chmod -R a+rX "$T/etc/moz/production/walg"
}

# people <env> <steps file> [vitest options]: the repo's own fixtures, or checks, against that environment's database and bucket with
# its keys and roles. Mail goes to the dev Mailpit and Redis is the dev one under this run's prefix, as in the
# integration tests; both must be up (`pnpm services:up`).
people() {
  local env=$1 step=$2 port=PG_PORT_$1 secrets=$T/etc/moz/$1/secrets
  local at="@127.0.0.1:${!port}/moz"
  # shellcheck disable=SC2034 # exported by `set -a`
  (
    set -a
    # shellcheck disable=SC1090
    . "$T/etc/moz/$env/env/worker.env"
    unset "${!VAPID_@}" EMAIL_API_KEY EMAIL_FALLBACK_PROVIDER EMAIL_FALLBACK_API_KEY
    APP_ENV=test NODE_ENV=test APP_URL=http://localhost:3000 EMAIL_PROVIDER=smtp SMTP_HOST=localhost
    EMAIL_FROM="Rehearsal <rehearsal@rehearsal.invalid>"
    DATABASE_URL="postgres://moz_app:$(<"$secrets/db-app")$at"
    DATABASE_URL_AUTH="postgres://moz_auth:$(<"$secrets/db-auth")$at"
    DATABASE_URL_WORKER="postgres://moz_worker:$(<"$secrets/db-worker")$at"
    DATABASE_URL_MIGRATIONS="postgres://rehearsal:$(rehearsal_password "$env")$at"
    REDIS_URL=redis://:moz@localhost:6379/1 REDIS_CACHE_URL=redis://:moz@localhost:6380/1
    REDIS_KEY_PREFIX="rehearsal:$S3_ROOT:$env:"
    S3_ENDPOINT="https://127.0.0.1:$S3_PORT" NODE_EXTRA_CA_CERTS="$T/s3/ca.crt"
    REHEARSAL_FACTS="$T/facts.json" REHEARSAL_STAGING_KEYS="$T/etc/moz/staging/env/worker.env"
    set +a
    cd "$REPO" && pnpm exec vitest run --config tests/rehearsal/shop-move/vitest.config.mts "$step" "${@:3}"
  )
}

# move <args…>: moz-shop-move without a terminal. typed <yes…> -- <args…>: at one, with these answers typed.
move() { SUDO_USER=rehearser on_host "$T/sbin/moz-shop-move" "$@"; }
typed() {
  local -a answers=()
  while [[ $1 != -- ]]; do answers+=("$1"); shift; done
  shift
  printf '%s\n' "${answers[@]}" |
    SUDO_USER=rehearser script -qefc "nsenter --preserve-credentials -U -m -t $HOST_PID $T/sbin/moz-shop-move $*" /dev/null
}

# ── Looking ──────────────────────────────────────────────────────────────────────────────────────────────────
psql_as() {
  local env=$1
  shift
  docker exec -i -u postgres "moz-$env-postgres-1" psql -X -q -v ON_ERROR_STOP=1 -d moz "$@"
}
rehearsal_password() { printf 'rehearsal %s %s' "$1" "$S3_ROOT" | sha256sum | cut -c1-32; }
# rows <env>: every row of every table as text. The heartbeats are the backup's own and move with every run.
rows() {
  psql_as "$1" -A -t <<'EOF' | sort
SET timezone = 'UTC';
SELECT format('SELECT %L || t::text FROM public.%I t', relname || '|', relname) FROM pg_class
 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relispartition
   AND relname NOT IN ('spatial_ref_sys', 'job_heartbeats') \gexec
EOF
}
# shape <env>: everything else a restore must bring back: definitions, owners, grants, roles and who is in them.
# A CHECK that was dumped and read once is printed with fewer brackets around the same ANDs, so those lines (and a CASE's in one) go without.
shape() {
  docker exec -u postgres "moz-$1-postgres-1" pg_dump --schema-only -d moz |
    sed -e '/^\\\(un\)\{0,1\}restrict /d' -e '/^ *CONSTRAINT .* CHECK \|^ *WHEN .* THEN (/s/[()]//g'
  psql_as "$1" -A -t -c "SELECT rolname, rolsuper, rolbypassrls, rolcanlogin FROM pg_roles ORDER BY 1" \
    -c "SELECT roleid::regrole, member::regrole, admin_option, inherit_option, set_option FROM pg_auth_members ORDER BY 1, 2, 3, 4, 5"
}
has_role() { [[ $(psql_as production -A -t -c "SELECT count(*) FROM pg_roles WHERE rolname = 'moz_shop_import'") == 1 ]]; }

teardown() {
  local env
  stop_host
  for env in staging production; do
    docker ps -aq --filter "label=com.docker.compose.project=moz-$env" | xargs -r docker rm -f -v >/dev/null 2>&1
  done
  docker rm -f -v "$MINIO" moz-production-drill moz-rehearsal-scratch >/dev/null 2>&1
  for env in staging production; do
    docker volume ls -q --filter "label=com.docker.compose.project=moz-$env" | xargs -r docker volume rm >/dev/null 2>&1
    docker network ls -q --filter "label=com.docker.compose.project=moz-$env" | xargs -r docker network rm >/dev/null 2>&1
    docker rmi "moz-rewards-$env:$SHA" >/dev/null 2>&1
  done
  if [[ -z ${PG_IMAGE_WAS:-} && -n ${PG_IMAGE:-} ]]; then docker rmi "$PG_IMAGE" >/dev/null 2>&1; fi
  gpgconf --homedir "$T/gnupg" --kill all >/dev/null 2>&1
  [[ -n ${KEEP:-} ]] || rm -rf "$T"
}
