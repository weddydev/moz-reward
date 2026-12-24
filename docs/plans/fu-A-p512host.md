# fu-A-p512host plan: backup and deploy script follow-ups from P5-12 (lane A)

Code, tests and docs only; no real host is touched. Branch `wip/fu-A-p512host`. Plan 23 Dec 2026; security design check done the same day: **C, D, E, F and G are built here; A and B are deferred to P5-12 step H** (§2b), so this branch doesn't change the Postgres image. Sources: the FOLLOWUPS lines from P5-12 (C-232 M1 and M3, step H LOW 4 and 5, step L), C-231, P0-E, P5-07.

## 1. Two delivery routes (the rule every item must pass)

| Route | Files | Reaches staging |
|---|---|---|
| **Release** | app code, `infra/compose/*`, `infra/postgres/*` (`moz-walg` is inside the Postgres image) | next Deploy |
| **Host** | `infra/host/moz-deploy`, `infra/host/moz-backup` | only at the next `harden.sh` run, by hand |

So for days a new release runs with the old host scripts, and after `harden.sh` a rollback runs an old release with the new ones. Neither order may be required. Each item was checked in all four pairings; the host never *needs* a new release and a release never *needs* the new host.

## 2. Items built here

### C. No way back to B2, and the R2 endpoint pinned on the host (LOW 4 + 5) (Host)
- **Change:** `/etc/moz/<env>/backup-endpoint` (root, 0600). `write-env <env> backup` checks it **before** writing anything: pinned → a B2 pair or another R2 endpoint is refused (the message names the RUNBOOK step, never the value). Not pinned → taken from the existing `backup.env` if that holds R2, else from this first R2 write. No person has to supply it.
- **Changing the pin:** `moz-deploy pin-backup <env>`, developers only (CI is refused by the request check), endpoint on stdin. Deleting the file is not the way: the next `write-env` would pin the old value from `backup.env` again. After a real move: `pin-backup`, Deploy, `wal-on` (RUNBOOK §6).
- **Failure modes:** a deploy whose R2 secrets went missing now fails at `write-env` instead of quietly changing bucket; staging keeps serving and backups keep their last good settings. `backup` is the last role written, so that Deploy's web, worker and caddy files are already on disk, unreleased; running containers keep theirs (except Caddy, which `origin-tls`, written before `backup`, recreates when the certificate changed), the next synthetic run or a recreated container would use the new ones (RUNBOOK §6 says so). An environment still on B2 is unaffected. A commit from before the R2 change can no longer be deployed; none is a rollback target.
- **Limit:** without `pin-backup` it trusts the first endpoint it sees. The pin appears at the first Deploy after `harden.sh`, so compare it then; on a rebuilt host pin it before the first Deploy (RUNBOOK §14).

### D. The worker without the auth login, the synthetic run with a smaller env (Release + Host)
- **Problem:** `worker.env` serves the worker daemon, which has no auth pool, and the synthetic run, which needs no push, storage or usage keys.
- **Change:**
  - `compose.yml`: the worker's `env_file` path becomes `${MOZ_WORKER_ENV:-${MOZ_ETC:?}/env/worker.env}` (nested default checked with `docker compose config`, 23 Dec).
  - `env.ts`: `DATABASE_URL_AUTH` may be missing. `bootPools` already refuses to start a web or synthetic process without it, so web still fails closed.
  - `moz-deploy write-env <env> worker`: writes `worker.env` as today, plus `worker-daemon.env` (no `DATABASE_URL_AUTH`) and `synthetic.env` (no `VAPID_*`, `S3_*`, `AUDIT_S3_*`, `GOOGLE_*`, `DEMO_EMAIL_BASE`, usage tokens). All 0600 root. `compose()` sets `MOZ_WORKER_ENV` to the daemon file, or for `cmd_synthetic` to the synthetic file, **only if that file exists and isn't older than `worker.env`** (an older moz-deploy may have written that since). Only moz-deploy's own `main()` does this: loaded by another script (lane B's `moz-shop-move`), `compose()` behaves as before and uses the full `worker.env`.
- **Why `synthetic.env` removes names instead of listing them:** if a later release requires a new setting, an allowlist on an older host would leave it out and fail every synthetic run.
- **Pairings:**

| | Old host | New host |
|---|---|---|
| **Old release** | today | variable ignored, full `worker.env`: today |
| **New release** | variable unset, full `worker.env`: today | daemon and synthetic files used |

  New host before its first `write-env`: the files are missing, so today's behaviour.
- **Failure modes:** other one-off worker commands (seed, demo sign-in check) get the daemon file; they use the worker's pools only, and the tests run them that way. The boot checks still open `DATABASE_URL`, so the synthetic file keeps it.
- **"Only this CLI selects synthetic" test:** matches any quote style, and lists every `setDbProcess(<not a literal>)` call: only `load-seed.ts`, whose type is `"web" | "worker"`.

### E. `write-env`: allowlist for the small roles only (C-231) (Host)
- **Change:** `caddy` (`APP_HOST`, `BASIC_AUTH_USER`, `BASIC_AUTH_HASH`, `UMAMI_HOST`, `MAINTENANCE`), `cloudflared` (`TUNNEL_TOKEN`) and `umami` (`APP_SECRET`) take only these names; `backup` already works this way. A test keeps the lists equal to what `scripts/deploy-env.mjs` can send. Caddy's names haven't changed since P0-15.
- **Dropped for `web` and `worker`:** their names change often (`DEMO_MODE` this week). With an allowlist, every new setting would block staging deploys until someone runs `harden.sh`. They keep the refusal list.

### F. Restore drill by age, and Postgres image prune (P0-E LOW) (Host)
- **Drill:** `drill_due` reads the age of `backup:restore-drill` from `job_heartbeats`: due at ≥ 28 days or when there is none. If the query fails or answers anything unexpected, a date in the future included → today's rule (the 1st), so it can never fail the dump. A failed drill is tried again the next night; the alert limit is 35 days, so there is room for several tries.
- **Prune:** `prune` also removes `moz-postgres:<hash>` images that no kept release directory of **either** environment uses. It also keeps every tag a container names (removing one tag of a shared image works even while a container uses it, and the drill looks its image up by tag). `.tmp.*` directories are ignored; one release directory that can't be hashed skips the whole prune. An error is logged and never fails a release. An older SHA deployed later rebuilds its image, as today.

### G. Schedules of a newer release after a rollback (Release)
- **Change:** in `jobProcessor`, a job of the `scheduled` queue that a scheduler created (`repeatJobKey`), whose name is unknown to `jobDef` **and** whose schedule id isn't in this release's `SCHEDULES`, keeps today's one-hour deferral, then completes with a `job.skipped_unknown_schedule` warning instead of failing. Any other unknown job still fails to the dead-letter table.
- **Failure mode:** none for our own schedules: a known job name without a handler still fails. It helps only once the release rolled back *to* has it.

## 2b. Deferred to P5-12 step H (to be proven on R2)

**Built 24 Dec 2026 on `wip/fu-A-walfolder` (item `fu-A-walfolder`), A and B with the design check's requirements.** The host file is `backup-lever/wal-folder`. Order for going live: (1) land alone at a quiet hour; the Deploy rebuilds the image and restarts staging's Postgres; check `pg_stat_archiver`. (2) `harden.sh` inside a freeze. (3) `sudo moz-backup wal-on staging`; check the new folder in the bucket and `last_archived_wal`. (4) `backup:verify --wal` for a time after (3), and for one before it. Steps 1 and 2 work in either order.

### A. WAL re-push (C-232 M1): narrow the window (Release)
- **Problem:** wal-g pushes the asked-for segment and, in the background, others that are waiting. A push that was stored but not recorded is pushed again; the bucket lock refuses it and archiving stops (loudly) until `wal-off` / `wal-on`.
- **Change:** `moz-walg` passes `WALG_UPLOAD_CONCURRENCY=1` for `wal-push`, so only the segment Postgres asked for is sent. `backup-push` keeps 2.
- **Failure modes:** a backlog after an outage drains one segment at a time; staging makes about one a minute, so it still catches up. That 1 really switches the background uploads off is from memory of wal-g's source: the integration test must show it, otherwise this change is dropped.
- **Not planned:** treating a refused push as success. It could turn today's loud stop into a silent gap, and the refusal can only be proven against R2.

### B. One WAL folder per database cluster (C-232 M3) (Release + Host)
- **Problem:** the prefix is always `<env>/wal`. A cluster rebuilt from a dump starts its segment names again, meets the old cluster's locked objects, and has no point-in-time recovery until they age out.
- **Change:**
  - `moz-walg`: new read-only subcommand `cluster-id` (from `pg_controldata "$PGDATA"`). If the root-owned file `/run/moz/backup-lever/cluster-id` exists, the prefix becomes `<env>/wal/<id>`; if not, exactly today's prefix. `walg.env` and its check don't change.
  - `moz-backup wal-on`: asks the container for its id. An id → write the file, remove the lever, take the base backup. Exit 64 (an older image without the subcommand) → remove any such file, carry on with today's prefix. Any other error → stop, lever kept.
  - `scripts/backup-pitr.ts`: accepts both layouts, `<env>/wal/…` and `<env>/wal/<10–20 digits>/…`. A base backup is identified by folder + name, and only WAL from its own folder is used. Local names stay built, never copied from a key.
- **Why only at `wal-on`:** the new folder needs its own base backup, and `wal-on` always takes one. A release alone never moves the folder.
- **Failure modes:**
  - File present but unreadable, malformed or for another cluster (data volume replaced) → `wal-push` fails, `health.backup` alerts, `wal-on` fixes it. Never a guess.
  - The base backup fails right after the switch → `backup:base-failed` alerts as now; the old folder still restores up to the switch; run `wal-on` again.
  - A deliberate deploy of an older SHA brings back an image that ignores the file: WAL goes to the old folder, without a base backup there until Sunday's. A *rollback* never touches Postgres. RUNBOOK §5: run `wal-on` after such a deploy.
  - A point-in-time restore keeps the cluster id and continues on a new timeline in the same folder, as today.
- The lock rule, its canary, the 35-day lifecycle and the storage total work on `<env>/wal/` as a prefix, so they cover the new folder.

### What the design check requires of A and B
- An older Postgres image that meets the new layout must be noticed: `cmd_release` and the nightly run both raise `backup:base-failed`; a RUNBOOK line alone isn't enough.
- Every `wal-on` starts a new folder, `<id>-<UTC stamp>`, not one folder per cluster for good.
- The restore tool fails, or names what would be lost, when another folder holds newer WAL than the one it chose, and it checks the restored control file's cluster id against the folder's.
- The host file: one strict format, written atomically, mode 0644; `backup-push` makes the same id check as `wal-push`.
- **Rollout, riskiest point:** any change in `infra/postgres/` changes the image hash, so the next Deploy builds the image on the VPS and restarts staging's Postgres (seconds without a database). One landing, at a quiet hour, then check `pg_stat_archiver`.

## 3. Left out, with the reason
- **`pg_read_all_stats` (item 8):** can't be narrowed safely without a migration. A function in `bootstrap.sql` alone would be missing locally and in CI, which don't run that file. Taking the right away also breaks a rollback: the previous release's audit export would no longer see other sessions' open transactions and could move past rows still being written, with no error. It needs 0152 or later (add the function, switch the export), then the revoke one release later. Stays with P5-14. **Corrected 25 Dec (fu-A-p512low):** the migration also needs an owner role with the stats right, which only `bootstrap.sql` can create on a server, so release 1 changes the Postgres image as well (FOLLOWUPS has the order).
- **Rest of the P0-E line:**
  - *Env files written before the release:* fixing it means keeping and restoring older secret files on the host, and a wrong restore is worse than the problem. Releases ignore settings they don't know.
  - *Demo sign-in check before `record_release`:* a slow first sign-in (seen in the rehearsal) would then roll back a healthy staging, and the usual cause, seed data, isn't undone by a rollback. The deploy already goes red.
  - *`deploy.yml` (older SHA on a CI re-run, smoke doesn't compare the release, no rollback smoke):* a lock-required workflow; its own item.
  - *`image-check.sh`:* provable only on a built image, so it goes with that workflow item.
  - *Lever read error in `health-monitor.ts`:* an app health rule, not a host script. Stays open.
  - *Second rollback flips back:* already documented (RUNBOOK §5).

## 4. Stays open after this item
- A and B (§2b), with their two FOLLOWUPS lines.
- Host steps, inside a staging freeze at a quiet hour: `harden.sh`, then the next Deploy, then compare the pin (`pin-backup staging`). Until then C, D (host half), E and F are built, **not live**. No `wal-on` is needed for this item.
- After both this and `moz-shop-move` are on main: run `scripts/moz-shop-move.test.ts` with the tests below. Its `finish` starts production's worker with the full `worker.env` (as today); the next release gives it the smaller file.

## 5. Tests
- **Unit, the scripts loaded as today:** `moz-deploy.test.ts` (C: first write, same, other endpoint, B2 after R2, B2 only, existing `backup.env`, unreadable pin, re-pin after a move, refused from CI; no value printed; D: the three files, stale and missing ones; E: names equal `deploy-env.mjs`) · `moz-deploy-release.test.ts` (D: what `compose()` passes, also when only loaded; F: prune) · `moz-backup.test.ts` (F: drill) · `infra-compose.test.ts`, `env.test.ts`, `boot-pools.test.ts`, `synthetic-check.test.ts` (D) · `orphan-schedule.test.ts` (G).
- **Integration:** `worker-env-pairings.test.ts` (D: the four release and host pairings through the real `docker compose config`) · `backup-pipeline.test.ts` (F: the drill's age from the database) · `jobs.test.ts` (G: BullMQ).
- **Pairings of the other parts:** C, E and F are host-only, G is release-only, and none reads anything the other side writes.

## 6. Rollout and rollback
- `infra/postgres/` is untouched, so the image hash is the same and no Deploy of this branch rebuilds or restarts Postgres because of it.
- **Release part (D's compose line and env schema, G):** a normal rollback undoes it.
- **Host part:** `harden.sh` from the previous checkout. The old scripts ignore the pin and the two extra files, which then count as stale if the new ones come back.
