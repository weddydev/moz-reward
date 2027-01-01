# syntax=docker/dockerfile:1
# Production image: one image for web (Next standalone `server.js`) and the worker/CLIs (esbuild bundles in
# /app/cli), tagged with the commit SHA by CI. The deploy ships it with `docker save | zstd | ssh` — no registry
# (ARCHITECTURE §9). P0-15 (C-21): the runtime holds no dev dependencies, no tsx, no package managers and no
# source tree, so Trivy scans it with no skips. Base pinned by digest (ENGINEERING §14).
# Public build-time values (NEXT_PUBLIC_*) are passed per environment as build args by the deploy job.

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node

FROM node AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# --ignore-scripts: the root "prepare" (lefthook install) needs a git checkout; the allow-listed native packages
# are rebuilt explicitly.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts && pnpm rebuild esbuild sharp

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG APP_ENV=production
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=""
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY=""
# Browser error reports: deploy.yml turns them on for production only (D5, 29 Dec 2026).
ARG NEXT_PUBLIC_SENTRY_ENABLED=false
ENV APP_ENV=$APP_ENV \
    NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY \
    NEXT_PUBLIC_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_VAPID_PUBLIC_KEY \
    NEXT_PUBLIC_SENTRY_ENABLED=$NEXT_PUBLIC_SENTRY_ENABLED \
    NEXT_OUTPUT=standalone
# Web: .next/standalone (server.js + traced node_modules). Worker and CLIs: dist/cli/*.mjs (scripts/bundle-cli.ts).
RUN pnpm exec next build && pnpm exec tsx scripts/bundle-cli.ts

FROM node AS runtime
# A build ARG is scoped to its stage and Next inlines only NEXT_PUBLIC_*: the server, worker and CLIs read APP_ENV
# at run time, so the runtime stage sets it again (first staging release, 15 Nov: seed failed "APP_ENV: missing").
ARG APP_ENV=production
ENV APP_ENV=$APP_ENV \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# Debian security fixes the upstream digest doesn't carry yet (27 Nov: libpam CVE-2025-6020 HIGH, Trivy on main):
# Trivy fails only on HIGH/CRITICAL with a fixed version, so taking Debian's fixed packages keeps the gate green
# without skips (DECISIONS 27 Nov). Lists removed so the layer stays small. `APT_REFRESH` (the UTC date, from CI
# and deploy) makes this layer rebuild once a day: a cached layer kept a fixed CVE out (KI-90, libzstd1 28 Nov).
ARG APT_REFRESH=unset
RUN echo "apt refresh: ${APT_REFRESH}" \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get -y -qq upgrade --no-install-recommends \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
# The runtime only runs `node`: drop the base image's package managers (npm carries HIGH CVEs; corepack, yarn).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
# Non-root (SECURITY §11). Files stay root-owned and read-only to the app user.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
# Static files (demo shop photos, PD-08): standalone output leaves public/ out; server.js serves it from here.
COPY --from=build /app/public ./public
# The bundles resolve their externals (native @node-rs/argon2) from the standalone node_modules beside them.
COPY --from=build /app/dist/cli ./cli
# The worker's print fonts (P2-06 QR & NFC kit PDFs: kit-pdf.ts reads ./assets/fonts from /app).
COPY --from=build /app/assets/fonts ./assets/fonts
# The demo Market's product photos (P4-10 D2): the staging seed reads them from ./src/server/db/seed-assets (cwd /app).
COPY --from=build /app/src/server/db/seed-assets ./src/server/db/seed-assets
# Migrations for the release step (`node cli/migrate.mjs`, run from /app: it reads ./drizzle).
COPY --from=build /app/drizzle ./drizzle
# The stack configs for this release (Compose with the Redis settings, Caddy, Postgres): `moz-deploy` copies them out of the image,
# so a deploy uses exactly the config tested with this code and CI never writes files on the host (P0-15).
COPY infra/caddy ./infra/caddy
COPY infra/compose ./infra/compose
COPY infra/postgres ./infra/postgres
# The restore checks run by the host backup drill (infra/host/moz-backup reads them from the current release).
COPY infra/backup/checks.sql ./infra/backup/checks.sql
USER node
EXPOSE 3000
# Liveness only; readiness (/api/health/ready) is checked by Caddy and the deploy job (P0-13/P0-15). The worker
# overrides the command (`node cli/worker.mjs`) and its compose service its own healthcheck.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
