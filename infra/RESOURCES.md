# VPS resource budget (plan v5)

One Hostinger KVM 4: **4 vCPU, 16 GB RAM, 200 GB NVMe**. Production and staging run as separate Compose projects on this host. Every container has a memory limit (`mem_limit` / `deploy.resources.limits.memory`); staging also has CPU limits so it can never starve production. The P0-15 compose files must match this table; change both together.

## Memory

| Stack | Container | Limit | Notes |
|---|---|---|---|
| Production | postgres (17 + PostGIS; app + Umami databases) | 4.5 GB | `shared_buffers` 2 GB, `effective_cache_size` 6 GB, `work_mem` 16 MB, `max_connections` 100 (budget, P0-20 per-role pools: (2 web + 1 deploy overlap) × 14 (app 10 + auth 4) + 1 worker × 12 (app 4 + system 8) + 1 synthetic run × 2 (auth 1 + system 1) + 15 reserved = 71 ≤ 80, checked at boot) |
| Production | web ×2 | 1 GB each (2 GB) | Node `--max-old-space-size=768`; pool 10 each |
| Production | worker (+ outbox relay) | 1.5 GB | image (sharp) and PDF jobs; pool 10 |
| Production | redis-queue | 512 MB | `maxmemory 384mb`, `noeviction`, AOF everysec |
| Production | redis-cache | 384 MB | `maxmemory 256mb`, `allkeys-lru` |
| Production | caddy | 128 MB | |
| Production | cloudflared | 128 MB | Tunnel for production hostnames |
| Production | umami | 384 MB | uses the production Postgres (own database) |
| **Production total** | | **≈ 9.5 GB** | |
| Staging | postgres | 1 GB | `shared_buffers` 256 MB, `max_connections` 80 (connection budget, P0-20: (2 web + 1 deploy overlap) × 14 + 1 worker × 12 + 1 synthetic run × 2 + 5 reserved = 61 ≤ 64 = 80% — checked at boot; idle connections cost a few MB each) |
| Staging | web ×2 | 512 MB each (1 GB) | two replicas so rolling deploys are rehearsed on staging |
| Staging | worker | 768 MB | |
| Staging | redis-queue | 256 MB | `maxmemory 192mb`, `noeviction`, AOF |
| Staging | redis-cache | 192 MB | `maxmemory 128mb`, `allkeys-lru` |
| Staging | caddy | 64 MB | noindex; behind the Tunnel only (P5-12 step F) |
| Staging | cloudflared | 128 MB | staging's own Tunnel (P5-12 step F) |
| **Staging total** | | **≈ 3.4 GB** | may be stopped after launch when not in use |
| Host | OS, Docker, page cache, backup jobs (pg_dump \| gpg, wal-g) | ≈ 1.5 GB outside the limits | 4 GB swap configured; alert if swap use > 1 GB sustained. The monthly restore drill (1st, ~02:30, minutes) runs a scratch Postgres capped at 1.5 GB with its data in a 1 GB tmpfs inside that cap (`infra/host/moz-backup` DRILL_MEMORY/DRILL_TMPFS); when the app database outgrows ~800 MB, move the scratch data to a disk volume |
| Marketing website (`moz-website`, its own repo and Tunnel) | all its containers | 1.6 GB | same server, not in these Compose files |
| **Total limits** | | **≈ 14.5 GB of 16 GB** | production 9.5 + staging 3.4 + website 1.6 |

Connection budget (checked at boot, ENGINEERING §6; per-role pools since P0-20): production web 14 × 2 + worker 12 (+ deploy overlap 14, synthetic checks' run 2 (auth 1 + system 1, every 10 min, KI-272), Umami and admin 15 reserved) = 71 ≤ 80% of 100.

## CPU

- Production: no CPU limits (it owns the host).
- Staging: `cpus` 1.7 in total across its containers (web 0.375 each, worker 0.25, postgres 0.25, redis-queue 0.25, cloudflared 0.1, caddy/redis-cache 0.05 each; web gave 0.025 each for the Tunnel, P5-12 step F, to be measured with `docker stats` at its first deploy; `infra/compose/staging.yml`); k6 smoke against staging never runs while production serves real users.
- redis-queue has 0.25 (0.05 until 25 Dec 2026, KI-292) for its restarts: it answers only once its append-only file is loaded. Measured locally with a 47 MB BullMQ file: 74 s at 0.05 (107 s on staging), 13 s at 0.25, 6.5 s at 0.5. 4 MB loads in 1.1 s and 8 MB in 2.1 s at 0.25. 4 MB (`infra/compose/compose.yml`) is only the floor for rewriting the file: with the 100% rule it can reach twice its last rewritten size, so a large live queue loads for longer. The share is a cap, not a reservation: production keeps the host when it is busy.

## Disk (200 GB)

- Postgres data: production + staging, alert at 80% disk (health job).
- WAL: archived every minute to the backup bucket (R2 `moz-backups-<env>`; Backblaze B2 until H-102) via wal-g (`infra/postgres/moz-walg`); `pg_wal` only grows while archiving fails. Disk alert at 80% → RUNBOOK §6 archive-off lever (`moz-backup wal-off`), then `wal-on` when the bucket works.

## Backup storage (Cloudflare R2 `moz-backups-<env>` from H-102; Backblaze B2's free 10 GB, one bucket, until then)

- On R2 the backups share the account's free 10 GB with the uploads and audit buckets; the hourly provider-usage check (P5-12 step C) alerts at 70% of the account total, and the per-environment budget below still alerts on the backups alone.

- Budget per environment prefix: **production 8 GB, staging 2 GB** (`BACKUP_STORAGE_BUDGET_BYTES`, `src/server/ops/health-rules.ts`); the nightly run records the prefix's total (`backup:storage`) and health.backup alerts at 70%.
- Estimate: the 1-minute forced switch archives up to 1,440 segments/day per environment. A near-idle segment (the health monitor's writes only) is mostly zeros and compresses to tens of KB; busy ones measured 0.9–2.5 MB (13 Nov spike). At ~50 KB average that is ~70 MB/day → ~2.5 GB for 35 days (production) and ~0.5 GB for 7 days (staging). **Measured on staging 16 Nov (D4):** near-idle objects average ~4 KB (163 objects, 681 KB) → ~6 MB/day, ~0.2 GB for 35 days (staging keeps the bucket's 35-day lock, DECISIONS 16 Nov); busy production segments still to be measured in P5-12. Lever if the 70% alert fires: raise `archive_timeout` to 300 s (RPO ≤ 5 min still holds, ~5× fewer objects), then shorten retention.
- Class C calls (list): ~50 pages/night for the storage total at 35 days of WAL, well inside 2,500/day.
- Docker images: last 3 production images + staging images; prune older ones in the deploy job.
- Logs: Docker json-file logs capped at **50 MB × 5 files per container**, compressed (`infra/docker/daemon.json`; about 16 containers → at most 4 GB); errors also go to Sentry. Caddy access logs (System page, C-35) roll in `/var/lib/moz/<env>/caddy-logs` (`infra/caddy/common.caddy`).

## When to move to the scale path

Triggers (ARCHITECTURE §12.1): CPU > 70% or RAM > 80% sustained for 1 h at peak → bigger VPS first; DB CPU > 70% sustained or DB size > 60% of disk → managed Postgres; p95 over target at peak after a bigger VPS → second app host; connections > 80% of max → PgBouncer + read replica.
