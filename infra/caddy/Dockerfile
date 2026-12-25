# Caddy with this folder's files (P5-12, KI-293; SECURITY §11). They are baked in, not mounted, so that a release with
# the same files is the same container to Compose and the front door stays up. Compose builds it on the host at the
# first release that brings a new content: the name `moz-caddy:<env>-<hash of this folder>` is in
# infra/compose/<env>.yml, and scripts/infra-compose.test.ts fails with the right name when a file here changed.
# Public files only: the origin certificate and key, caddy.env and the logs stay on the host (mounts and env_file).
# No `# syntax=` line, so the build fetches no frontend; the base is the image moz-deploy hashes the login with.
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ARG CADDYFILE
COPY common.caddy cloudflare-origin-pull-ca.pem /etc/caddy/
COPY ${CADDYFILE} /etc/caddy/Caddyfile
COPY maintenance /srv/maintenance
