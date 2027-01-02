# RUNBOOK — Moz Rewards operations

For the two developers on call (best effort, business hours; ARCHITECTURE §11). Each procedure says **when** to use it, **steps**, and **how you know it worked**. Steps marked *(P0-15)* need the VPS and staging stack, which P0-15 builds; until then they are the plan, not yet rehearsed. Every phase extends this file for what it added.

**Alert and Owner lines (P5-13):** every procedure starts with them; `scripts/runbook.test.ts` checks it (§1–3 and §15 are reference, not procedures). **Alert** names what tells us: an alert kind from §1 (emailed by the worker's health monitor), an UptimeRobot monitor, a GitHub issue, or "none (…)" with how the problem is found instead. **Owner** is who acts: **developers** = both developers, best effort in business hours, uptime alerts to both phones, no 24/7 rota (ARCHITECTURE §11); **platform team** = whoever holds the named admin role in `/admin`. Post-launch support is a separate agreement with the client: until the human confirms the support model (HUMAN_TASKS H-24), "developers" means the two of us during the build.

Sections: [1 Alerts](#1-alerts-what-each-email-means) · [2 System page](#2-reading-the-system-page) · [3 Health endpoints](#3-health-endpoints) · [4 Deploy](#4-deploy) · [5 Rollback](#5-rollback) · [6 Restore and outbox replay](#6-restore-and-outbox-replay) · [7 Redis loss](#7-redis-loss) · [8 Worker down](#8-worker-down) · [9 Key leak](#9-key-leak) · [10 Email outage or quota](#10-email-provider-outage-or-quota) · [11 Free-tier quota exhausted](#11-free-tier-quota-exhausted) · [12 Disk full](#12-disk-nearly-full) · [13 Tunnel down](#13-cloudflare-tunnel-down) · [14 VPS rebuild](#14-full-vps-rebuild) · [15 Logs](#15-logs) · [16 Demo accounts on staging](#16-demo-accounts-on-staging) · [17 Shop-code lookups](#17-shop-code-lookups-scode) · [18 Data key](#18-rotate-the-data-encryption-key-data_encryption_key) · [19 Switch off the service worker](#19-switch-off-the-service-worker-kill-switch) · [20 Integrity issues](#20-integrity-issues-reconciliation-triage) · [21 Stuck outbox or receipts](#21-stuck-outbox-rows-or-receipt-pdfs) · [22 SSE storms](#22-sse-reconnect-storms) · [23 Review help](#23-review-help-on-off-and-the-daily-number) · [24 VAPID keys](#24-vapid-keys-web-push-rotate-or-recover) · [25 Activation failures](#25-shop-activation-failures) · [26 Invoice re-issue](#26-invoice-re-issue-missing-pdf-lost-email-wrong-invoice) · [27 Uploads](#27-upload-pipeline-failures-shop-photos-logos-banners-receipt-photos) · [28 Data requests](#28-data-requests-export-dsar-and-deletion) · [29 Retention alarm](#29-retention-purge-alarm) · [30 View-as audit](#30-view-as-shop-auditing-what-an-admin-saw) · [31 Staging load-test data left behind](#31-staging-load-test-data-left-behind-p2-16) · [32 Staging load-test IP exemption](#32-staging-load-test-ip-exemption-p2-16-step-n) · [33 Push provider failure](#33-push-provider-failure-web-push) · [34 Announcement stuck in fan-out](#34-announcement-stuck-in-fan-out) · [35 Email](#35-email-provider-failover-and-the-budget-near-the-cap) · [36 Review help](#36-review-help-kill-switch-and-spend) · [37 Announcement fan-out 10k on staging](#37-announcement-fan-out-10k-on-staging-p3-14-criterion-4) · [38 Fraud monitor](#38-fraud-monitor-flag-review-and-actions-p4-08) · [39 Broadcasts](#39-broadcasts-cancel-stuck-sends-resend-emergency-stop-p4-09) · [40 Customers search index after a Postgres upgrade](#40-customers-search-index-after-a-postgres-upgrade-p4-10) · [41 Moderation backlog and a missed 48-hour review](#41-moderation-backlog-and-a-missed-48-hour-review-p4-04) · [42 Illegal content](#42-illegal-content-take-it-down-and-keep-the-records-online-safety-act) · [43 Fraud](#43-fraud-a-high-severity-flag-p4-08) · [44 Game exploit](#44-game-exploit-rewards-paid-for-scores-that-werent-played-fairly-p4-06-p4-07) · [45 Marketplace kill switch](#45-marketplace-kill-switch-p4-01-p4-05) · [46 A shop asks to end a private offer early](#46-a-shop-asks-to-end-a-private-offer-early-h-79) · [47 Audit log export and verification](#47-audit-log-export-and-verification-p5-07-security-12) · [48 Break-glass admin account](#48-break-glass-admin-account-p5-07-security-15) · [49 Renewing security.txt](#49-renewing-securitytxt-p5-07-rfc-9116) · [50 Weekly ZAP, CodeQL alerts and SBOMs](#50-weekly-zap-codeql-alerts-and-sboms-p5-07-security-10) · [51 Shop invoices and payment records](#51-shop-invoices-and-payment-records-the-6-year-removal-from-1-jan-2034) · [52 Synthetic checks](#52-synthetic-checks-p5-12-step-d-decisions-p5-12-step-d) · [53 Host reboot window](#53-host-reboot-window-0430-uk-t-4) · [54 Tunnel cut-over](#54-tunnel-cut-over-staging-and-production-behind-cloudflare-tunnel-t-5-c-44) · [55 A deploy while a backup runs](#55-a-deploy-while-a-backup-runs-and-the-other-way-round) · [56 Host reboot in the middle of a backup](#56-host-reboot-in-the-middle-of-a-backup) · [57 Incident process](#57-incident-process-triage-contain-rotate-tell-the-client-ico-within-72-hours) · [58 Rotate secrets and keys](#58-rotate-secrets-and-keys-planned-or-after-a-leak) · [59 Error-budget policy](#59-error-budget-policy) · [60 Data protection complaints](#60-data-protection-complaints) · [61 Common failures](#61-common-failures-symptom--where-to-go) · [62 Rotate the lookup key](#62-rotate-the-lookup-key-blind_index_key) · [63 Two-step reset for a shop team](#63-reset-a-shop-owners-or-staff-members-two-step) · [64 Forgotten password](#64-a-forgotten-password-shop-team-or-admin) · [65 The lock on private production](#65-the-lock-on-private-production-the-list-opening-rollback-p5-14-w3-t-28) · [66 Play reviewers' sign-in](#66-the-google-play-reviewers-sign-in-p5-13-c-327) · [67 Secrets in GitHub environments](#67-stagings-and-productions-secrets-in-their-own-github-environments-404-h-149) · [68 Fresh demo shops](#68-fresh-uk-demo-shops-on-production-p6-01)

Ground rules: rotate or contain first, investigate second. Never paste a secret into chat, a ticket or a log. Record what happened in `progress/SESSION_LOG.md` (and a DECISIONS entry if you changed how something works).

---

## 1. Alerts: what each email means

Alert emails go to every address in `ALERT_EMAILS` (both developers). Subject: `[Moz <env>] <security|ops> alert: <kind>`. **One email per kind per window**; later events of the same kind are counted and reported in one follow-up ("N more …"). The window is 5 min, and 30 then 60 min while a kind keeps firing (back to 5 after 2 h quiet). Per UK day at most 4 deliveries per kind and 12 per pool (health/quota alerts have their own pool, so a noisy kind can't silence them), then one `alert.ceiling` email per pool: alerts can never use up the email quota that sign-in links need. The health monitor checks every minute.

| Kind | Means | Go to |
|---|---|---|
| `auth.lockout` | A staff/admin account (or an unknown address) hit the sign-in lockout. Many in a row = password spraying. | Check the audit log (`auth.lockout` rows) for one account vs many; if many, consider the Cloudflare rate-limit rule. The account owner also got an email (≤ 3/day). |
| `error.unexpected` | An unhandled error in an action, route, page, Better Auth or after-commit work. Detail: `where` and `requestId`. | Sentry (search the request id), then the host logs for that `requestId` (§15). |
| `outbox.stale` | Outbox rows waiting > 2 min to be dispatched: the relay or redis-queue is stuck. | §8 (worker) and §7 (Redis). |
| `outbox.lost` | Dispatched jobs vanished from redis-queue (re-dispatched automatically). | §7 — usually a Redis restart without its AOF. |
| `notifications.undelivered` | *(P1-10)* A notice job could not read what it announces (a programme change notice whose owner lost the role before the job ran, RLS hides the version; or, with `inviteId`, an owner invite that has used its 50 sends: that owner may have no working link: check the mail provider's log or ask the owner first, and only if nothing arrived revoke the invite and make a new one), so nothing was sent. Detail: `job`, `shopId`, `version`. | Rare by design. Check the shop's team; if the notice still matters, a current owner re-saves (or wait for the admin re-send tool). |
| `health.partitions` | *(P1-10; P2-13 adds `audit_logs`)* Fewer than 2 months of `notifications` or `audit_logs` partitions exist ahead (`detail.monthsAhead` names the table); inserts fail once a month has none, and for `audit_logs` that means every audited action. | Check the `partitions-ensure` job (daily 03:17, §8); run it by hand as `moz_worker`: `SELECT ensure_notifications_partitions(3)` / `SELECT ensure_audit_partitions(3)` (`pnpm worker` must be healthy). |
| `health.sweep` | *(P1-13)* A scheduled sweep is **late** (no successful run within its interval + grace: points-expiry 26 h, request sweeps 15 min) or **slow** (last run over its limit: points-expiry 15 min, request sweeps 2 min). Detail: `late[]` (`name`, `lastRunAgeSec`), `slow[]` (`name`, `lastRunMs`). Limits in `src/server/ops/sweeps.ts`. | Late: is the worker up and the `scheduled` queue moving (`health.queue_lag`, `health.failed_jobs`)? A failing run retries and dead-letters: read its error on the System page. Slow: the worker log line `sweep <name> done` (ms, counts); look for lock waits or growth. Points expiry is idempotent: re-running it by hand is safe (`runPointsExpiry`). *(P2-03)* `top-spenders` (daily 03:30, 26 h + 15 min limits): while it is late the Customers page ranks "Top 10%" live (correct, slower); re-running it is safe (`runTopSpendersRefresh`, an older run never replaces a newer snapshot). *(P2)* `retention` → §29; `uploads-sweep` → §27; `dsar-exports-sweep` → §28. |
| `integrity.issue` | *(P1-17)* The integrity run (04:00 or on demand) found **new** mismatches between the ledger and the cached counters, receipts, rewards or requests. Detail: new and open counts per check. Nothing was changed. | §20. |
| `dsar.failed` | *(P2-13)* A customer's data export failed: over 200 MB (`too_large`), its job died (`timed_out`), or the requester is no longer an admin owner/support. Detail: `requestId`, `failure`. | Admin → Customers → Data requests: answer it by hand before its due date (one calendar month). |
| `recovery.failed` | *(P2-13)* An approved account recovery failed its last check at completion (e.g. the new address was taken during the hold, the account was blocked). Detail: `recoveryId`, `failure`. The login email did not change. | Admin → Customers → the customer: contact them, open a new recovery if still wanted. |
| `erasure.refused` | *(P2-13)* An erasure an admin owner queued was refused by its job: the account became a shop's only active owner (`sole_owner`) or an admin (`admin`) after it was queued. Nothing was erased; the deletion request stays open. | Ask the shop to transfer ownership (or close it), then "Erase now" again before the due date. |
| `push.refused` | *(P3-07)* A push service refused pushes with 400, 403 or 413, or answered with a redirect (counts by status per fan-out job; never an endpoint). Nothing is retried and no device is removed. A 403 from every service means our VAPID key pair is wrong (or was rotated without the public key). | 403: check the worker's `VAPID_PRIVATE_KEY`/`VAPID_PUBLIC_KEY` pair (the image is built with the same `VAPID_PUBLIC_KEY_<ENV>`; RUNBOOK §24). 413: a payload over the limit is a bug (the builder caps it at 3,072 bytes). 400/30x: look at the push service's status page. |
| `email.application_ceiling` | *(P2-16)* More than 50 `/join` confirmation mails today (or their counter in redis-queue is unreadable): later applicants today get no "we've received your application" mail. Their applications are saved and reviewed as usual. Sent once a UK day. Detail: `ceiling`, `reason` (`ceiling` / `counter_unavailable`). | `ceiling`: look at today's applications on `/admin/applications`; a flood of junk = someone is using `/join` to send mail (consider the Cloudflare rule, H-46). Real applicants can be emailed by hand. `counter_unavailable`: §7. |
| `codes.exhausted` | Five random public codes in a row were taken (shop code, member ID…); nothing was created and the caller saw an error. Detail: `kind`, `attempts`. | One alert is chance-level impossible at today's size (30⁶ ≈ 729 M codes): look for a bug in the generator or a unique index on the wrong column; if the code space is genuinely filling up, lengthen the code (DECISIONS). |
| `health.db` | Postgres did not answer the monitor within 2 s. | `docker compose ps postgres`, its logs; disk (§12). |
| `health.redis` | redis-queue did not answer. Jobs, rate limits and alert dedup are affected; requests needing limits fail closed (503). | §7. |
| `health.redis_memory` | *(P2-16)* redis-queue uses ≥ 70% of its `maxmemory` (INFO `used_memory`; staging 192 MB). It is `noeviction`, so when full it refuses writes: jobs, rate limits (fail-closed actions answer 503) and the mail counters stop. Detail: `usedPct`, `usedMemoryBytes`, `maxMemoryBytes`. Never raised while no limit is set (`maxmemory` 0). | §7 "Memory filling up". |
| `health.scheduler` | No scheduler heartbeat for 3 min (checked once the worker has run 3 min): repeatable jobs aren't running. | §8. |
| `health.queue_lag` | A queue's oldest waiting job is > 60 s old. Detail names the queue. | §8; System page queue table. |
| `health.failed_jobs` | Jobs were dead-lettered in the last 10 min. | System page → failed jobs; Sentry (`where: job <queue>:<name>`). |
| `health.disk` | Disk ≥ 80% on `DISK_PATH`. | §12. |
| `health.backup` | (from P0-15) last dump > 26 h, WAL archive > 10 min, or restore drill > 35 days. `dumpFailed` with a fresh dump (`dumpAgeHours` 0–1; System page "Last nightly dump") is a **bucket lock** problem: the dumps are safe, the journal names the folders (its last line, unless the restore drill failed that night too; `dumpAgeHours` is 0–1 only just after the run) (§6). `dumpFailed` with yesterday's dump: the dump itself failed. | §6 backups; P0-15 backup scripts. |
| `quota.email` | ≥ 70% of today's combined email cap used. | §10. |
| `quota.sentry` | ≥ 70% of Sentry's monthly error quota used (our own count). | §11. |
| `quota.email_resend` | *(P5-14)* ≥ 70% of this environment's share of Resend's 100 a day used (`EMAIL_RESEND_DAILY_CAP`; our own count). From here mail without a one-time link goes through the other provider first. Detail: `sentToday`, `cap`. | §10. |
| `email.password_link_delayed` | *(P5-14)* Resend refuses mail (down, or over its limit), so a password link waits and is tried again for up to 2 hours. Detail: `resetId`, `reason`. | §10. |
| `quota.email_month` | *(P5-12)* ≥ 70% of Resend's monthly allowance used (`EMAIL_MONTHLY_CAP`, default 3,000; our own count of its mails). Detail: `sentThisMonth`, `cap`. | §35 and §11. |
| `quota.r2_storage` | *(P5-12)* R2 storage across every bucket of the account ≥ 70% of the free 10 GB (read hourly by the `provider-usage` sweep). Detail: `storageBytes`, `cap`, `usedPct`. | §11 (backups are never stopped to save space). |
| `quota.r2_ops` | *(P5-12)* This month's R2 Class A or Class B operations ≥ 70% of the free tier. Detail: both counts and caps. | §11. |
| `quota.uptime_monitors` | *(P5-12)* UptimeRobot monitors ≥ 70% of the free plan's 50. Detail: `monitors`, `cap`. | §11: remove an unused monitor before adding one. |
| `health.origin_firewall` | *(P0-15 C1b)* The origin lock's daily refresh failed, or hasn't succeeded for 36 h. Detail: `lastRefreshAgeHours`, `failed`. | §13 and §54. |
| `health.synthetic` | *(P5-12 step D)* A synthetic check (public pages, Wallet and Offers with the sealed test account) failed, or none succeeded for 30 min. Detail: `lastOkAgeMin`, `failed`. | §52. |
| `health.demo_signin` | *(W6)* Staging only: the demo owner's sign-in check (each release, and the demo reset) failed and hasn't passed since. Detail: `lastOkAgeHours`. | The failed step is in the journal (`journalctl -u moz-seed-reset`) or the Deploy run's log; the next pass clears it. A rollback doesn't run the check again, so the alert stays until the next release's check passes. |
| `signin.refusals` | *(go-live point 3)* 10 sign-in requests refused within 15 minutes (at most one alert a day). Detail: how many per reason (`origin`, `callback`, `crossSite`, `state`); never an address. | First try to sign in yourself; `health.synthetic` is the surer sign of a real fault. Nobody can sign in: compare `APP_URL`, the trusted origins and the Google callback address with DECISIONS 23 Dec, correct the env, deploy. Sign-in works (with email and with Google): a scanner, nothing to do. |
| `auth.admin_ip_denied` | *(C-24)* An admin account was refused because its address is outside `ADMIN_IP_ALLOWLIST` (at the password, at session creation, or on an account change). Detail: `userId`, `ipHash`, `where`. The deny stands whatever happens to the email. **Not raised today:** the allowlist is optional (SECURITY §1) and set on neither staging nor production (`scripts/deploy-env.mjs` doesn't pass `ADMIN_IP_ALLOWLIST`; unset = no restriction; FOLLOWUPS P5-14). | One of us on a new network: add the address to the allowlist (once deploy-env passes it: env, then a deploy). Nobody we know: treat the account's password as known, §57 (incident) and §9. |
| `erasure.overdue` | *(P5-01)* A deletion request is still pending 5 days before its legal due date (one calendar month, or 30 days if sooner): an admin's request waiting for "Erase now", or a self-service one the backstop couldn't finish. | §28: finish it today. |
| `complaint.received` | *(P5-01)* A customer made a data protection complaint (its id only). | §60: log it the same working day. |
| `complaint.ack_due` | *(P5-01)* Daily: open complaints whose written acknowledgement is due within 7 days (30 days from the complaint). | §60: acknowledge them now. |
| `audit.integrity` | *(P5-07)* The audit chain doesn't match its write-once copy, or a month's rows don't match what was exported. Critical: sent past the daily ceilings. | §47; treat it as a possible incident (§57) until explained. |
| `audit.export_lag` | *(P5-07)* The hourly audit export is more than 3 hours behind (or its bucket is missing). | §47. |
| `audit.drop_refused` | *(P5-07)* The retention job left an audit month in place (not exported yet, or its count differs). | §47. |
| `auth.break_glass_sign_in` | *(P5-07)* The sealed break-glass owner signed in. One email per sign-in. | §48: expected only if one of us opened the seal; otherwise §57 at once. |
| `auth.break_glass_failed` | *(P5-07)* A wrong password or code for the break-glass account (at most one email per account per 15 min, with the count). | §48. |
| `auth.break_glass_changed` | *(P5-07)* The CLI created or removed the break-glass account. | §48: expected only during a planned change. |
| `auth.staff_second_factor_reset` | *(P5-14)* An admin owner reset a shop owner's or staff member's two-step; one email per reset, with the admin, the member, the shop and how they were checked. | Expected when one of you did it. If neither of you did: treat that admin account as taken over (end its sessions, reset its two-step), and reset the member's two-step again yourself (§63), which kills the link that was sent. Steps for a reset: §63. |
| `auth.password_reset` | *(P5-14)* A shop owner or an admin chose a new password with an emailed link; one email per change. Detail: `userId`, `role`, `channel` (`self`, or `admin` when an admin owner sent the link), `resetId`, and for `admin` `sentBy`, that owner's user id (`null` once the account is gone). Two-step is unchanged: signing in still needs their code. | Usually expected. An admin's: ask them, by phone. `channel: admin` that `sentBy` didn't send, or an owner who says it wasn't them: §64 "An alert you didn't expect". |
| `auth.password_reset_volume` | *(P5-14)* The 40th self-service password link in 24 hours, everyone together, then the 60th and 80th. Detail: `last24h`. At 100 they stop: `auth.password_reset_stopped`. | Look at `auth.password_reset_requested` in the audit log: many people at once is someone working through a list of addresses, one person is a nuisance. Every ask passed Turnstile, so check its analytics too. §64. |
| `auth.password_reset_stopped` | *(P5-14)* The 100th self-service password link in 24 hours, the last one: nobody gets a new one until the oldest are a day old. Links already mailed still work, and an admin owner's link neither counts nor stops. Detail: `last24h`. | As for `auth.password_reset_volume`, and today: somebody who really forgot their password is locked out meanwhile, unless an admin owner sends them a link (§64). |
| `auth.review_access_on` | *(P5-13)* An admin owner turned on or renewed the Google Play reviewers' sign-in. It closes by itself after 14 days. | Expected only around a Play submission (§66). If neither of you did it: switch it off, then treat that admin account as taken over. |
| `auth.review_failures` | *(P5-13)* The 10th wrong try at the reviewers' sign-in within 24 hours. Detail: `failures`. | §66: look at `auth.review_sign_in` in the audit log. One address is a reviewer mistyping or a nuisance, many is guessing; the code can't be guessed in practice. |
| `auth.review_stopped` | *(P5-13)* The 100th wrong try within 24 hours: the reviewers' sign-in switched itself off and its sessions ended. | §66: rotate the code, then switch it on again if a Play review is running. |
| `auth.review_session` | *(P5-13)* The health job found a reviewers' session while the switch was off or past its 14 days, and deleted it. An ordinary switch-off or expiry (up to a minute and a half ago) ends the sessions without this alert. | Check who changed the switch and read `auth.review_sign_in` in the audit log. |
| `fraud.flag` | *(P4-08, C-101)* A fraud rule raised a new flag. Detail: `flagId`, `rule`, `severity` only (ids, never names). One email per flag, batched per 5 min; `HIGH severity` in the subject when the batch holds a high flag, which the daily ceiling never holds back (flags it did hold back are counted in the next day's `alert.ceiling` digest). | §38: open `/admin/fraud/<flagId>`. High: the same working day. |
| `broadcast.scheduled` | *(P4-09)* An admin owner scheduled a platform broadcast or chose "Send now". Detail: `broadcastId`, `sendAt`, `adminId`. A tripwire for a hijacked admin owner account. | Expected (one of us sent it): nothing. Otherwise §39: cancel it while ahead, or the emergency stop once sending; then §9. |
| `alert.ceiling` | A pool's daily alert budget (12 deliveries; detail names the pool) is used up: later alerts until UK midnight are in the logs and on the System page only. | Open the System page now; something is badly wrong or an attack is under way (§1 kinds by frequency in the logs). |

## 2. Reading the System page

`/admin/system`, admin owner only (two-step verified). It shows the worker's latest health snapshot (taken every minute), not live queries.

- **Header**: when the snapshot was taken. A yellow banner "more than 3 minutes old" = the worker isn't writing snapshots → §8.
- **Alerts raised by this snapshot**: the same kinds as §1; the emails for them are deduplicated, the page is not.
- **Status**: Database, Redis (queue) (with its memory as a share of `maxmemory`, amber from 70%), Redis (cache) and Scheduler. The cache may be down without an outage (the app reads from Postgres, slower).
- **Free-tier quotas**: emails sent today vs `EMAIL_DAILY_CAP`; Sentry errors this month vs `SENTRY_MONTHLY_QUOTA` (amber at 70%).
- **Outbox and failed jobs**: rows waiting and the oldest wait; dead-lettered jobs (unresolved, and new in the last 10 min).
- **Host and backups**: disk use, database size, SSE connections (from P1-10), backups (from P0-15).
- **Queues**: waiting, active, delayed, failed and the oldest waiting job per queue (amber over 60 s).
- **Requests, last hour** (P5-12, C-305): per route pattern (`GET /s/[code]`, never a raw path), requests per minute, the total, p95 latency (the upper bound of its band, amber from 1 s) and the share of 5xx answers (amber from 1%; a 4xx isn't ours). The worker reads Caddy's access log (`/var/lib/moz/<env>/caddy-logs/access.log`, no query strings, headers or IPs) once a minute and keeps minute buckets in redis-queue for 3 hours. "Read … ago" over 3 minutes = the worker is down (§8) or can't read the log: the files must be mode 0640, group 1000 (`moz-deploy` fixes old ones at every release; Caddy creates new ones 0640); the worker logs "route stats: access log not read" at most once an hour. Lines written in the minute before Caddy rolls the log (50 MiB) can be missed: a small dip, not an incident. `(static)` = public files, `(other)` = paths no route serves (scanners).

## 3. Health endpoints

| Endpoint | Used by | 200 means | Body |
|---|---|---|---|
| `/api/health/live` | anyone | the web process answers | `{"status":"ok"}` |
| `/api/health/ready` | deploys, UptimeRobot | Postgres and redis-queue answer, on the `limiter` and the shared limiter's `ratelimit` connection (503 otherwise; KI-238) | status only; with header `Authorization: Bearer $HEALTH_TOKEN` also per-check latency, cache and worker age |
| `/api/health/ready?for=caddy` | Caddy, every 5 s per replica | the same until the replica has been ready once, then Postgres alone (KI-292) | as above |
| `/api/health/worker` | UptimeRobot (P0-15) | the worker's monitor ticked within 3 min | status only |

A stopped worker does **not** fail `ready` (it must not take the web out of Caddy); it fails `/api/health/worker`.

On staging these three URLs (exactly these paths) skip the basic-auth password, so UptimeRobot needs no password (DECISIONS 16 Nov); a Basic header sent to them is removed, a Bearer one passes. **UptimeRobot monitors (staging):** HTTP(s) `https://staging.mozrewards.com/api/health/ready` and `/api/health/worker`, and a keyword monitor on `/api/health/live` for `"status":"ok"`; 5-min interval; alert contacts: both developers' emails + the app on both phones. Production monitors are added in P5-12.

## 4. Deploy

**Alert:** none (a planned operation; a failure shows as a red Deploy run, and the previous release keeps serving).
**Owner:** developers (a production tag is started by one of us).

*(P0-15)* Staging deploys on every green push to `main`; production on a `v*` tag, started by a human.

**The release workflow (production; P5-13).** One release = one commit on `main` that went through CLAUDE.md §1 (gate, green CI on that exact commit). The tag names the release; the deploy job takes the tag's commit SHA (`deploy.yml` has no tag input, DECISIONS "P5-13 step B").
- Tag it: `git tag -a vX.Y.Z <sha> -m "vX.Y.Z" && git push origin vX.Y.Z` (the next number after `git tag --list 'v*' --sort=-v:refname | head -1`).
- Start it: `gh workflow run deploy.yml -f environment=production -f action=deploy -f sha=$(git rev-list -n 1 vX.Y.Z)`. Production needs the full 40-character SHA; there is no "main's head" default.
- **Refusals (both GitHub modes, `resolve` job):** a SHA that isn't on `main`, and a SHA without a **successful** CI run for its push to `main` ("has no successful CI run for its push to main"). A tag pushed while its CI is still running is refused the same way: wait for the green run, then start it again. Each deploy reads the secrets of its own GitHub environment (`staging` / `production`, started from `main` only) and nothing else: a required one that is missing there stops it.
  - Proof (P5-13, `docs/evidence/P5-13-walk.md`): `scripts/deploy-env.test.ts` runs the job's own script against every one of these refusals, and GitHub refused a real one on 15 Nov 2026 (run 43735061182). To check it again, run that test; no dispatch is needed.
- The tag push itself goes through the pre-push hook like any push. A tag on a commit that is already on `main` has nothing new to check; the CI rule above is the deploy's, not the tag's.
- **What the job does:** builds the image with production build args, scans it again (Trivy + slim runtime) and keeps an SBOM artifact, ships it (`docker save | zstd | ssh deploy@<vps> load`), then `moz-deploy release production <sha>`: the new release's `bootstrap.sql`, migrations as the release step (one-off container, owner URL over the SSH session only), `web-1` → `/api/health/ready` → `web-2`, then the worker (it drains), then the published-port check. Smoke: while `MAINTENANCE=on` (`infra/deploy/production.env`) the public hostname must answer the maintenance page (503, `Retry-After: 3600`, title "Moz Rewards — coming soon"); once it's off, the synthetic checks (§52) run through the public URL.
- **Dry run behind the maintenance page (P5-13 step C, before launch):** the same two commands with `MAINTENANCE=on`; record the start and end times of the deploy and of the rollback (§5) in SESSION_LOG. Done on 1 Jan 2027: `v0.1.3` out, back to `v0.1.2` and forward again, the deploy in 3 min 36 s, the two rollbacks in 41 and 42 s (the walk has the runs and times).
- **Launch:** a commit that sets `MAINTENANCE=off` and `SYNTHETIC_ENABLED=true` together (§52), released as above.

1. Check CI is green on the commit for its push to main (`gh run list --commit <sha> --workflow ci.yml --branch main --event push --limit 1`) and the System page shows no open alerts.
2. Production: the two commands above. Staging: nothing to do (automatic); a redeploy of an older main commit is `gh workflow run deploy.yml -f environment=staging -f sha=<sha>` (mind §5 step 2's warning). By itself staging never goes back: when the CI run of an older commit is re-run or finishes late, its Deploy is skipped as soon as a newer main commit has a green CI run (the log says which; if that one's Deploy failed, re-run that Deploy). Re-running a Deploy: "Re-run all jobs" or only the failed ones; an automatic deploy looks for a newer green commit again either way; one started by hand (`gh workflow run`) deploys the commit it was given. With "Re-run failed jobs" the deploy job does it in its first step and stops red ("is not deployed, nothing was changed"). Every staging deploy is skipped while the repo variable `STAGING_DEPLOY_PAUSED` is `true` (demo freeze).
- *(P1-10)* Migration 0027 needs the NOLOGIN role `moz_partitions`, which only the bootstrap can create on the VPS (moz_owner has no CREATEROLE). Nothing to do by hand: every deploy runs the **new** release's `bootstrap.sql` before its migrations. If the migration ever reports `role "moz_partitions" does not exist`, the bootstrap step didn't run: the deploy stops before switching replicas.
- *(P1-18)* A migration that runs `VALIDATE CONSTRAINT` (0037 validates every CHECK added `NOT VALID` so far) fails if an old row breaks the check, and the deploy then stops before switching replicas. Before such a deploy, count the failing rows on the target (`sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X -q`, paste the block), and fix the data first if any count is above 0:
  ```sql
  DO $$ DECLARE c record; n bigint; BEGIN
    FOR c IN SELECT conrelid::regclass AS t, conname, pg_get_expr(conbin, conrelid) AS e
               FROM pg_constraint WHERE contype = 'c' AND NOT convalidated ORDER BY 1, 2 LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE NOT (%s)', c.t, c.e) INTO n;
      RAISE NOTICE '% %: % failing rows', c.t, c.conname, n;
    END LOOP;
  END $$;
  ```
3. The job ships the image (`docker save | zstd | ssh … docker load`), runs migrations in a one-off container, then replaces `web-1`, waits for `/api/health/ready`, replaces `web-2`, then the worker (it drains for 60 s). Caddy keeps running, and so do open live streams, unless the release changes its files, `caddy.env` or its compose settings (KI-293). Then it is recreated, and new requests fail for a few seconds (4-5 s measured with staging's CPU share); a rollback over such a change does the same.
4. **Worked when:** the job is green, `/api/health/ready` and `/api/health/worker` are 200, the System page snapshot is fresh, Sentry shows no new issues for the release (`APP_RELEASE` = the SHA).
- A failing health check aborts the deploy and leaves the previous version serving: read the job log, fix, deploy again.

## 5. Rollback

**Alert:** none of its own (found by a red deploy smoke, new Sentry issues or `error.unexpected` for the release, or UptimeRobot right after a release).
**Owner:** developers.

*(P0-15)* When a release misbehaves and a fix isn't minutes away.
1. `gh workflow run deploy.yml -f environment=<staging|production> -f action=rollback`. The host switches web-1, web-2 and the worker back to its **recorded previous release** (`/var/lib/moz/<env>/release-previous`; `sudo moz-deploy status <env>` prints current and previous). No rebuild: the host keeps the newest 3 images plus the current and previous release's. A rollback runs during a demo freeze too.
2. **A second rollback flips back** to the release you just left (previous and current swap). To go further back you'd deploy that older SHA (§4 command with its `sha`), but **prefer rolling forward**: a deploy re-runs **that** release's `bootstrap.sql` (and on staging its demo seed), and an older bootstrap can undo newer grants (e.g. releases before P5-07 revoke `pg_read_all_stats` from `moz_worker`, which breaks the audit export). Only after reading the older release's `bootstrap.sql` against today's. After deploying a SHA from before the WAL folders (P5-12 step H), run `sudo moz-backup wal-on <env>` (§6 "WAL folders"; the Deploy log warns and `backup:base-failed` alerts).
   - **Production: never past the first release with the lock against strangers** (§65), by rollback or by deploying an older SHA: that code is open to everyone.
3. The rollback job checks itself: `/api/health/ready` through the public hostname (200), then the synthetic checks (§52). While the host has the maintenance page on (the job asks the host, not `production.env` on main), the public hostname must show that page itself, another 503 is red. **The synthetic checks don't run then:** green says that both web replicas answered ready on the host, not that the pages work. "Could not reach the host over SSH" means the synthetic checks didn't run, not that one failed. Red with "connection lost, the rollback may have worked": look at `sudo moz-deploy status <env>` first; a second rollback would return to the release just left. Red with "the rollback is done, but …" means the older release runs and is broken too: don't roll back again (step 2), look at the log. By hand: `sudo moz-deploy status <env>` and the pages the release touched; staging: the "Staging stays unbroken" checks.
4. **Across a migration:** migrations are expand-only by default: the migration linter (`scripts/check-migrations.ts`, in `pnpm lint` and CI) refuses destructive statements (drop, rename, type change, `SET NOT NULL`, truncate, delete) unless the file carries a `-- contract:` line, and a non-concurrent index on an existing table. So the previous image runs on the new schema and the rollback needs no database step. Never roll a migration back by hand. A release is **not** backward-compatible when the previous release would break on it: any migration with a `-- contract:` line (drop/rename of something the previous release may still read), and a `VALIDATE CONSTRAINT` or a new `CHECK`/trigger that refuses rows the old code still writes (the linter doesn't catch these: read the release's migrations). Such a release says so in its commit and SESSION_LOG; if it misbehaves, **roll forward** (fix and deploy) instead of rolling back, or deploy a release older than the contract step only after checking it doesn't read what was dropped.
   - **The restore drill after a code rollback past a migration that adds a `SECURITY DEFINER` function** (0170, for example): the older release's `infra/backup/checks.sql` doesn't know the function, so the drill (§6) fails at its definer check for that reason only. The backup is fine; the drill passes again with the newer release.
   - **Queued jobs the older release doesn't know** (for example `email:admin-owner-changed`, W6): its worker puts them off for 1 hour from when they were queued, then dead-letters them (`health.failed_jobs`, "No handler for …"). After a rollback longer than that, once the newer release runs again, retry them by hand from the System page's failed jobs; the older release can't run them.
5. **Worked when:** as §4, with `APP_RELEASE` back to the previous SHA. Write down why and the times in SESSION_LOG.
6. **Back past the countries release (IC-1 to IC-3, migration 0162):** the old release's feed shows only the 3 oldest running Featured places across all countries, and happy hours on a shop's own clock (outside the UK) pause: no extra gold, badge or start notice. Both come back by themselves on rolling forward, except at a shop that saved its loyalty programme meanwhile: its hours stay paused until the owner checks and saves them (the form says so).

## 6. Restore and outbox replay

**Alert:** `health.backup` for a broken backup chain; lost or corrupted data has no alert (found by a report, `integrity.issue` or a failed release).
**Owner:** developers (the restore key is in the password manager).

When data is lost or corrupted (or after §14). Targets: RPO ≤ 5 min (WAL), RTO ≤ 2 h.
1. *(P0-15)* Stop the web and worker containers (keep Postgres): no writes during the restore.
2. *(P0-15)* Restore: base backup + WAL to the chosen point (`wal-g backup-fetch` + `recovery_target_time`), or the latest nightly dump (`gpg --decrypt` with the private key from the password manager, then `pg_restore`). Note the **restore point** time with its time zone.
   **After a suspected compromise** of the host or its backup token (§57), don't take the newest: a dump or WAL written since then can hold the attacker's changes. Settle the earliest time they could have had access, then restore from the last dump **uploaded before it**, or to a `--target-time` before it (on a new host: §14 step 4, never `latest`). Go by the upload time the bucket shows (R2 → `moz-backups-<env>` → `<env>/dumps/<date>/`), not by the date in the name: the token can add files, but the 30-day lock keeps it from changing or deleting older ones. Access that began more than 30 days ago is past the lock: older dumps (kept 35 days) may have been deleted or replaced. Everything written after the restore point is lost, so tell the client.
3. Start Postgres. Migrations run only as part of a release (the host has no pnpm): if the restored data is older than the running release's last migration, deploy the current SHA again (§4) before step 4; it applies what is missing and changes nothing if the database is current. Once the worker is up (step 4), check the data: `sudo docker exec moz-<env>-worker-1 node cli/integrity-check.mjs` reports no open issue. If `BLIND_INDEX_KEY` was rotated after the restore point, also run `keys:rehash` (§62 step 5): the restored phones carry the old key's lookup values. Not sure? Run it: with nothing to do it changes nothing.
4. **Start the worker, then replay the outbox.** redis-queue died with the old data, so jobs written shortly before the restore point may never have run. On the host, with the restore point minus ~10 min; first count, then send:
   ```
   sudo docker exec moz-<env>-worker-1 node cli/relay.mjs --replay-since "2026-11-10T14:05:00+00:00" --dry-run
   sudo docker exec moz-<env>-worker-1 node cli/relay.mjs --replay-since "2026-11-10T14:05:00+00:00"
   ```
   (`pnpm relay` is the same command in a local checkout; the host has no pnpm.) The worker's own sweep picks up jobs lost more than 10 min ago as soon as it runs, so a smaller number than expected is normal, and nothing runs twice: both use the outbox id as the job id. More than 24 h back needs `--force` (a typo there re-sends days of side effects).
5. Start the web. **Worked when:** System page fresh with no alerts, outbox waiting = 0, a test sign-in email arrives. Then, **after any restore, run `sudo moz-backup wal-on <env>`**: a point-in-time restore continues on a new WAL timeline, which the older base backups can't use, so without a new base backup everything written until Sunday's could not be restored.

**Prove a backup restores: `pnpm backup:verify` (P0-15 D3; every phase end, H-29; monthly after launch).** The
host never holds the private key, so only this proves the uploaded dumps decrypt. On an encrypted laptop disk,
with `pnpm services:up` running:
```
export R2_RESTORE_ENDPOINT=… R2_RESTORE_ACCESS_KEY_ID=… R2_RESTORE_SECRET_ACCESS_KEY=…   # "Moz Rewards: R2 backups", this shell only
pbpaste | pnpm backup:verify --env staging --key-file -   # key copied from the password manager (not typed: no scrollback)
unset R2_RESTORE_ENDPOINT R2_RESTORE_ACCESS_KEY_ID R2_RESTORE_SECRET_ACCESS_KEY; pbcopy </dev/null   # Windows: Get-Clipboard | …, then Set-Clipboard $null
```
The R2 restore token is the bucket's **read-only** token (H-102), never the host's backup token; the endpoint is
`https://<account id>.r2.cloudflarestorage.com` and the bucket `moz-backups-<env>` follows from `--env`. Until B2
is closed (H-102 step 5) its old backups are verified with `B2_RESTORE_KEY_ID` / `B2_RESTORE_KEY` instead (no
`R2_RESTORE_*` set in that shell).
gpg asks for the key's passphrase. `--env production` (real customer data) refuses unless the disk is encrypted:
FileVault (macOS) or LUKS (Linux) is checked; on Windows add `--disk-encrypted` only with BitLocker on. It lists `<env>/dumps/`, takes the newest dump (fails if older than 26 h by the server's upload time, or named in the future,
`--max-age-hours` to change), checks its size, the sha256 recorded at upload and the OpenPGP header, imports the
key into a throwaway GNUPGHOME (must be the pinned fingerprint), decrypts straight into `pg_restore` in a
`--network none` scratch container and runs `infra/backup/checks.sql`. **Worked when:** the last line is
`backup:verify: PASS`; everything (container, key, files) is removed even on Ctrl-C. Note the result in SESSION_LOG.

**Prove point-in-time recovery: `pnpm backup:verify --wal --target-time <ISO with zone>` (P0-15 D3b, AC4; with
every `backup:verify`).** Same shell, key and disk rules as above; pick a time a few minutes ago (it must be after a
base backup finished and its WAL must be archived, so not within the last ~2 min):
```
pbpaste | pnpm backup:verify --env staging --key-file - --wal --target-time 2026-11-16T09:30:00Z
```
The first run builds the staging/production Postgres image from `infra/postgres` (amd64; a few minutes, emulated
on Apple silicon). It lists every object under `<env>/wal/` (on B2 every version), takes the newest base backup that finished (and was
uploaded) before the target, and fetches its files plus its timeline's WAL up to 30 min after the target, the
**oldest** version of each object on B2 (a note says when a key has more; R2 keeps no versions). Every data object must be OpenPGP
ciphertext: a plaintext one fails the run. gpg on the laptop removes the encryption (the key never enters a
container) and the bytes go straight into a tmpfs of a scratch container with no network, where wal-g unpacks the
base backup and Postgres replays WAL to the target and promotes; then `checks.sql`. **Worked when:** a
`pitr|pass|…` line names the base backup and where recovery stopped, and the last line is `backup:verify: PASS`.
"The archived WAL ends before …" means the target is too recent (or WAL was uploaded late): pick an earlier time.
"… holds N newer WAL files that this base backup can't use": WAL went to another folder that has no base backup (see
"WAL folders" below); with "of timeline …", the database was restored on this host and no base backup was taken since
(step 5); if nobody restored it, somebody added that file with the host's backup token: treat it as a leaked token (§57).
Otherwise run `sudo moz-backup wal-on <env>`. That needs the running database. When its host is lost and the other folder
has no base backup of its own, what it held is lost (the nightly dumps may be newer than the point restored to). When it has
one (the "goes further" line below names it too), nothing is lost: see there.
"… holds WAL up to …, further than …" ("goes further"; "beside" instead of "further than" when both folders end at the
same WAL segment; read it the same way): the newest base backup's folder ends before (or with) another folder that
is older or has its own base backup, which `wal-on` alone never causes. First the harmless reasons, each for up to 35 days:
- the database was restored twice from the same backup (until the second one's WAL has caught up), or went back to its old
  host after a restore on another one;
- one of the two is `<env>/wal/` itself, whose name doesn't say which database it is from: the database was rebuilt from a
  dump since, or an older Postgres image runs or ran (it archives there);
- a `wal-on` whose own base backup failed: the database archives into the new folder, and the newest base backup is still
  in the one before. Harmless and no leaked token (§57): run `wal-on` again, and check that it finishes its base backup.

None of those: the newest base backup is a copy somebody made with the host's backup token: §57, and restore as below. A
proof fails on the line. When the newest base backup is in `<env>/wal/` itself, it fails once the unpacked files name the
other folder's database (a database rebuilt from a dump since has another id: a WARNING). When the other folder is
`<env>/wal/` itself, it is a WARNING; so it always is in a real restore, which goes on. Read it before you trust a PASS.
To get the database back from the other folder, pick a `--target-time` just before the copy was uploaded (the Last Modified of its `…_backup_stop_sentinel.json`): the other folder's base backup is then the newest. What was
archived there after that time is still in the bucket; `backup:verify` has no option to choose a folder, so a developer
leaves the copy's folder out of the listing in their own checkout for that run.
**Files someone added with the host's backup token** can't stop a restore to a time more than 30 min before they were added
(WAL is read up to 30 min after the target): later WAL and base backups don't count, and what was put into a base backup's folder after it finished is left out (the WARNING "…
objects were added to base backup …" names it: treat it as a leaked token, §57; files added more than 30 min after the
target aren't looked at, so there is no WARNING for those). Files added earlier can stop
it with an error: a made-up base backup is chosen as the newest
and fails ("… is missing from the archive"), more than 100 of them give "only the newest 100 are looked at". Then pick a
`--target-time` more than 30 min before the first of them was uploaded (the bucket's Last Modified).
**A complete copy or forgery can PASS.** With the token, somebody can copy an older base backup and its first WAL files into
a newer folder, or build a whole one: `latest` takes the newest, so the restore can be silently older or hold their
changes. The "goes further" line catches a plain copy, not one that fakes the later WAL files too. So if the token may have
leaked, never use `latest`: pick a `--target-time` before the leak, and always check that the time of the last commit
(the `pitr|pass|…` line) is when you expect it.
**"Too many objects":** "more than 200000 objects under `<env>/wal/` from before …" or "more than 2000 pages of objects …":
35 days of WAL is about 50,000 objects, so someone filled the folder with the host's backup token (§57: replace the
token, or it goes on). The lock keeps the added keys for 30 days, so don't try to delete them. The first message: pick a
`--target-time` more than 30 min before the flood began (the bucket's Last Modified). No such time, or the second message
(every key is read, whatever its time): raise `MAX_LISTED` or `MAX_PAGES` in `scripts/backup-pitr.ts` in your own
checkout, for this run only (don't commit it), and run it again. They only protect the laptop: a page is one
request, and a million objects take a few hundred MB of memory.
"No base backup … finished before …": run `sudo moz-backup base <env>` on the host, or pick a later time.
- Never `gpg --decrypt` a wal-g object by hand: wal-g writes text-mode literal packets and gpg rewrites their line
  endings, which corrupts the zstd stream. `gpg --output - --unwrap` keeps the bytes; backup:verify does this.

**Replay limits (C-31).**
- Replay re-dispatches outbox rows that still exist after the restore. Jobs are idempotent inside our database (a completed row is skipped), so repeats there are harmless.
- A side effect that happened **after** the restore point, recorded only in data the restore threw away, can run **again**: e.g. an email sent at 14:07 whose outbox row (completed at 14:07) was lost when restoring to 14:05 is sent a second time. Internal effects re-run idempotently; external ones (emails, push, payments later) need provider-side idempotency keys (P2 adds them for payments). Tell the client if customers may have received duplicates.
- Never replay further back than needed: every extra minute is more possible duplicates.

**WAL archiving and the archive-off lever (P0-15 D2).** Postgres archives WAL every minute through
`/usr/local/bin/moz-walg` (wal-g, encrypted to the pinned backup key); a weekly base backup runs Sundays 03:30
(`moz-basebackup@<env>.timer`). The System page shows "Last WAL archive" (from `pg_stat_archiver`) and "Last base
backup"; health.backup alerts when WAL is > 10 min old or failing, the base backup is > 8 days old or failed, the
lever is set, storage reaches 70% of the environment's backup share, or the key expires within 30 days.
- **The bucket unreachable (R2 down) or the key pair wrong, and `pg_wal` growing** (disk alert, §12): `sudo moz-backup wal-off <env>` sets
  the lever (`/etc/moz/<env>/backup-lever/archive-off`, root-owned, mounted read-only into Postgres). Segments are
  then passed over and recycled. Point-in-time recovery has a **gap** from that moment; nightly dumps continue.
- **As soon as the bucket works again:** `sudo moz-backup wal-on <env>`. It starts a new WAL folder, removes the lever and takes a base backup at
  once, so point-in-time recovery restarts from there. Never remove the file by hand without that backup.
- A new environment starts with the lever set (`moz-deploy init-env`): the first deploy with the backup token
  (H-102) writes `/etc/moz/<env>/walg/walg.env`; then run `wal-on` once.
- **WAL folders (P5-12 step H).** Every `wal-on` starts a new folder, `<env>/wal/<cluster id>-<UTC stamp>/`, so a new
  or restored database never meets locked objects of an earlier one. The name is in
  `/etc/moz/<env>/backup-lever/wal-folder` (root-owned; never edit it by hand). Until the first `wal-on` with this
  `moz-backup`, there is no such file and WAL goes to `<env>/wal/` itself. A restore finds the right folder by itself
  and never mixes two.
  - **"WAL failing" with `moz-walg: … wal-folder is for another database cluster` (or `is malformed`, `can't be read`)**
    in the Postgres log: the data volume was replaced. `sudo moz-backup wal-on <env>`.
  - **"doesn't archive to its WAL folder"** in a Deploy log or the `moz-backup` journal (`backup:base-failed` alerts, and
    again every night): an older release's Postgres image runs, which ignores the file and writes to `<env>/wal/`,
    where no current base backup is. `sudo moz-backup wal-on <env>` now, and once more after the next newer Deploy.
- **Moving an environment from B2 to R2 (H-102, once per environment).** The R2 bucket `moz-backups-<env>` exists
  with its 35-day lifecycle (and the `<env>/dumps/` and `<env>/wal/` lock rules, 30 days each), and `R2_BACKUP_ACCESS_KEY_ID_<ENV>` /
  `R2_BACKUP_SECRET_ACCESS_KEY_<ENV>` are set; `S3_ENDPOINT_<ENV>` is already the account's R2 endpoint. (1) Install
  the new `moz-backup` and `moz-deploy` on the host **before** a workflow that sends the R2 token runs (they
  still accept B2): `scp -r infra <you>@<host>:moz-infra`, then `ssh -t <you>@<host> "sudo bash
  moz-infra/host/harden.sh"`. An old moz-deploy refuses the R2 keys, so that Deploy fails at `write-env … backup`
  rather than half-switching: install, then re-run it. (2) Run the Deploy: it writes `backup.env` and `walg.env` for R2 (the job log has no "still go to
  Backblaze B2" warning; `moz-deploy` logs `wrote <env>/walg/walg.env (R2)`). WAL now goes to R2, which has no base
  backup yet: (3) at once `sudo moz-backup base <env>`, then `sudo moz-backup run <env>`. (4) On a laptop,
  `backup:verify` with the R2 restore token, dump and `--wal`. **Worked when:** both PASS from R2. B2 keeps the old
  backups until they age out (35 d); point-in-time recovery to before step (3) reads B2 (`B2_RESTORE_*`).
- **The pinned R2 endpoint (`/etc/moz/<env>/backup-endpoint`).** The host accepts backup settings for one R2 endpoint only
  and never goes back to B2 once it was on R2. The pin appears at the first `write-env <env> backup` after `harden.sh`,
  so at the **next Deploy**, not at the install; it takes the endpoint already in `backup.env`. Compare it once with the
  Cloudflare dashboard (R2 → the account's S3 API endpoint): `sudo moz-deploy pin-backup <env>`, type the dashboard's
  value; "unchanged" means it matches (anything else would replace the pin, so type it from the dashboard, not from CI).
  - **"pinned to another R2 endpoint" in a Deploy log** when nobody moved the account: the endpoint secret (or the missing
    R2 token) in GitHub is wrong; correct it and run the Deploy again. If nobody can explain it, §9.
    What has happened by then: `backup` is the last role written, so web, worker and caddy settings of that Deploy are
    already on disk; `backup.env` and `walg.env` are unchanged, nothing was released, and running containers keep the
    settings they started with. Only something that recreates a
    container (a rollback, `load-test-ip`) or the next synthetic run would use the new files. The re-run Deploy settles it.
  - **A real move to another account:** `sudo moz-deploy pin-backup <env>` with the new endpoint, then the Deploy, then at
    once `sudo moz-backup wal-on <env>` (the new bucket has no base backup, so point-in-time recovery restarts there),
    `sudo rm -f /var/lib/moz/<env>/lock-canaries-dumps /var/lib/moz/<env>/lock-canaries-wal` (they are the old bucket's, and would be missed in the new one) and
    `sudo moz-backup run <env>`. Don't delete the pin file instead: the next `write-env` would pin the old value again.
- Check: `sudo docker exec moz-<env>-postgres-1 psql -U postgres -Atc "SELECT * FROM pg_stat_archiver"` —
  `last_failed_time` newer than `last_archived_time` means archiving is failing; the reason is in
  `docker logs moz-<env>-postgres-1` (lines starting `moz-walg:`).
- **Bucket lock rules (R2; C-232).** Two lock rules on `moz-backups-<env>`, `<env>/dumps/` and `<env>/wal/`, 30 days
  each (Cloudflare dashboard → R2 → the bucket → Settings → Bucket lock rules). Every nightly `moz-backup run` uploads
  a canary `<env>/<folder>/.lock-canary-<date>` to each and deletes it, then tries the canary of 29 days ago as well (a
  rule cut to a few days; skipped while the first canary is younger, or when no backup ran that night): the journal says
  `bucket lock on <env>/<folder>/ holds (… HTTP 409)`. The host keeps the dates of the canaries it uploaded in
  `/var/lib/moz/<env>/lock-canaries-<folder>` (35 days, like the bucket).
  - **A lock problem never costs the night's backup.** The dumps are uploaded and checked, both folders, the WAL folder, the
    metrics and the drill are done as on any night, and `backup:dump` is recorded; then `backup:dump-failed` right after it
    (health.backup alerts) and the run fails, with one line per problem and the last line `the dumps of <env> are uploaded and
    checked, but the bucket lock check failed on: …`. When the drill fails the same night, the run stops there and that last line is
    missing: the lines per problem are further up in the journal. A dump that failed looks different: `FAILED: dump (<env>)`, and
    `backup:dump` stays at the night before.
  - **`bucket lock canaries this host uploaded are gone from <env>/<folder>/: <dates>`** fails the run, every night until
    those dates are 30 days old: someone deleted them (`(uploaded on …)`: and uploaded them again later), so the rule was off or shorter and the dumps or WAL of those days may
    be gone too. Check the rule, then the dumps and WAL, and treat it as a leaked token (§57). Once that is settled, take the dates off the
    record so the nightly run passes again: `sudo sed -i '/^<date>$/d' /var/lib/moz/<env>/lock-canaries-<folder>`.
    The run fails once more when such a date is 29 days old and its dumps are there (the next message): expected.
    Both (the 30 days and the one more failure) hold for canaries that are really gone, not for a date marked `(uploaded on …)`.
  - **`the bucket lock canary … was already there, uploaded on …`** fails that night's run: the host uploads a canary on its
    own day, so somebody put it there with the host's backup token (§57). It isn't recorded; the next nights pass, and this
    day too fails once more when it is 29 days old.
  - **`the bucket lock canary … is gone though that day's dumps are there`** fails the run: that day isn't on this host's
    record. You took it off after one of the two messages above; or someone deleted the canary before this host was rebuilt or its record was lost, or that night's run was cut off
    before it was uploaded. Check that night's journal (`sudo journalctl -u moz-backup@<env> --since <date>`): a run that
    failed after `dump moz: …` and logged `no bucket lock canary … yet` explains it, and the next UTC day's run passes again;
    without that, treat it as a deletion. (Nights before the date this `moz-backup` was installed never logged that line:
    there, a run that failed after `dump moz: …` is explanation enough.)
  - **`no …/lock-canaries-<folder>: starting it from the canaries in the bucket`** is normal on a new or rebuilt host.
    A **WARNING that the record had lines that are not a date, or was empty,** is not: the good dates are kept and the rest
    comes from the bucket, so a canary deleted before that night is no longer missed. Compare the bucket's
    `.lock-canary-` dates of the last 29 days with the nights a backup ran.

  **A green re-run doesn't prove the 30 days:** when the
  old canary's delete goes through, it is put back as a new object, which any rule protects. Read the 30 days in the
  dashboard. **`bucket lock missing on <env>/<folder>/`** (the run fails and alerts): the
  rule was removed or its prefix changed; put it back (prefix `<env>/<folder>/`, 30 days), then
  `sudo moz-backup run <env>`. Treat an unexplained removal as a possible compromise of the Cloudflare account (§9 Key
  leak).
- **A refused WAL re-push** (`moz-walg:` lines with a 403/409/412 on `…/wal_005/<segment>` in the Postgres log,
  health.backup "WAL failing"): wal-g pushed a segment R2 had already stored but whose answer never reached it (a crash
  between upload and `.done`, a network drop, or `moz-walg`'s timeout killing a hung push), and the lock refuses the
  second upload. Postgres archives in order and retries the same segment, so nothing is lost but archiving is stuck
  and `pg_wal` grows. `moz-walg` uploads one segment at a time, so only the segment Postgres is asking for can be hit.
  (a) Confirm it's one segment: `pg_stat_archiver.last_failed_wal` stays the same, and the bucket listing shows that
  segment in the current WAL folder with a LastModified near the first failure (the stored copy is the earlier upload
  of the same segment). (b) `sudo moz-backup wal-on <env>`: the stuck segment and all later ones go to a new folder,
  where nothing refuses them, and the fresh base backup restarts point-in-time recovery there. (If `/etc/moz/<env>/backup-lever/wal-folder` doesn't exist afterwards, the Postgres image is older than the folders: `sudo moz-backup
  wal-off <env>` until `last_archived_wal` is past that segment, then `wal-on` again.) (c) Note the gap (from the first
  failure to the new base backup) in SESSION_LOG. Never delete the stored segment (the lock refuses it anyway) and
  never remove the lock rule to get past it.

## 7. Redis loss

**Alert:** `health.redis`, `health.redis_memory`, `outbox.lost` (§1); UptimeRobot on `/api/health/ready`.
**Owner:** developers.

**redis-queue** (BullMQ, rate limits, alert dedup, email/Sentry counters; AOF everysec, `noeviction`).
- Symptoms: `health.redis`, `/api/health/ready` 503, actions needing a rate limit return "temporarily unavailable" (fail-closed), sign-in limits closed. Alerts still arrive (the worker dedups in memory while Redis is down).
1. `docker compose ps redis-queue` and its logs: OOM, disk, AOF corruption (`redis-check-aof --fix` on a copy first).
2. Restart it. With the AOF intact nothing is lost; BullMQ resumes. It answers once the file is loaded (`DB loaded from append only file` in its log): seconds with a small queue (KI-292). 4 MB is only the floor for rewriting the file: above it, it is rewritten when it has doubled since the last time, so it can reach twice its last rewritten size and a large live queue loads for longer (about 0.27 s per MB on staging's 0.25 CPU). Public pages stay up meanwhile.
   A release restarts it only when its settings in `infra/compose/*.yml` or its image changed; new certificates or ACLs still need a restart by hand.
3. If the data is gone: the outbox sweep re-dispatches rows dispatched > 10 min ago and still open (`outbox.lost` alert) — or run §6 step 4 from the time of the loss. Rate-limit and lockout counters restart from zero (accepted).
4. **Worked when:** ready 200, `health.redis` stops, outbox waiting drains, System page queues move.

**Memory filling up** (`health.redis_memory`, *P2-16*): rate-limit keys stay here on purpose (on redis-cache an LRU eviction would silently reset a limit), so a flood of distinct limit keys grows this instance. Per-IP limits key IPv6 on its /64 and also on its /48 (10× the allowance), and a refused hit writes nothing, so rotating /64s inside one /48 stops adding keys once that /48 is full. Find what is big: `redis-cli --tls … --user <admin> --bigkeys` and `INFO keyspace`; many `<prefix>rl:*` keys = a spray (they expire with their window; consider the Cloudflare rule, H-46); a long `bull:*:wait` or `failed` list = §8. If it keeps climbing: raise `--maxmemory` in `infra/compose/<env>.yml` within the host's RAM (infra/RESOURCES.md, DECISIONS line) and redeploy. **Worked when:** the System page's Redis (queue) row is back under 70% and the alert stops.

**redis-cache** (cache + pub/sub, `allkeys-lru`): losing it is not an outage — reads fall back to Postgres (slower), SSE fan-out (P1-10) reconnects. Restart it; nothing to restore. While it is down every realtime stream gets `degraded` and the pages poll every 15 s; on recovery the shared subscriber re-subscribes and the streams get `ready` (the pages refetch). The System page's "Live connections (SSE)" reads per-process counts kept here, so it shows "—" meanwhile.

## 8. Worker down

**Alert:** `health.scheduler`, `outbox.stale`, `health.queue_lag` (§1); UptimeRobot on `/api/health/worker`.
**Owner:** developers.

Symptoms: `/api/health/worker` 503, stale System page banner, `health.scheduler`, `outbox.stale`, `health.queue_lag`.
1. `docker compose ps worker`; logs: look for `worker.start_failed` (env or database role refused at boot — the message names the variable) or crashes (Sentry, `process: worker`).
2. Restart it. It re-registers schedules idempotently and the relay picks up waiting outbox rows.
3. **Worked when:** `/api/health/worker` 200 within a minute, outbox waiting and queue lag fall back to 0.
- Locally: `pnpm worker` (needs `pnpm services:up`).

## 9. Key leak

**Alert:** none (found by a report, a provider's notice, or an alert that points at misuse, e.g. `auth.break_glass_sign_in`, `broadcast.scheduled`, `auth.admin_ip_denied`).
**Owner:** developers (rotate first; a key held only in a provider dashboard needs that account's holder).

Rotate first, investigate second. This is the **contain** step of the incident process (§57: open an incident record first, it takes a minute). Inventory and rotation consequences: SECURITY §7; how to rotate each secret: §58.
1. Identify the secret and every environment that used it (each environment has its own values).
2. Generate the new value as in the inventory (`openssl rand -base64 32|48`, or the provider's console for Resend/Brevo/R2/Google/Turnstile/Sentry).
3. Update the GitHub secret (in the right place, or both: §58 "Where") and the password manager; redeploy (§4) so the deploy job rewrites the host env file. Revoke the old value at the provider.
4. Consequences: `AUTH_SECRET` signs everyone out; `MEMBER_QR_SIGNING_KEY` invalidates saved QR codes; `DATA_ENCRYPTION_KEY` is never rotated in place: follow §18; `BLIND_INDEX_KEY` follows §62 (phones are re-hashed after the deploy); database passwords need the P0-15 bootstrap re-run; `HEALTH_TOKEN` needs the deploy scripts updated; the VAPID pair follows §24 (every device re-subscribes).
5. Investigate: how it leaked (gitleaks history, logs, a laptop), what it could reach (audit log, provider logs). Personal data exposed → §57 steps 5–6 (tell the client; 72 h to the ICO if reportable).
6. **Worked when:** the old value is refused at the provider and the app is healthy on the new one.

## 10. Email provider outage or quota

**Alert:** `quota.email`, `quota.email_resend`, `quota.email_month`; `email.password_link_delayed`; `health.failed_jobs` once both providers fail (§1).
**Owner:** developers.

- **Resend down or over its cap**: sends fail over to Brevo automatically (P0-19); logs show `email provider failed; sending through the fallback`. Nothing to do unless both fail. **Not the password link** (§64): it goes through Resend only, see the next line but one.
- **Both failing**: auth emails fail; the action shows a retry message. Check status pages; if a key was revoked, see §9. Jobs retry with backoff, then dead-letter (`health.failed_jobs`); re-run them from the System page later (P2) or re-dispatch with §6 step 4.
- **Password links while Resend fails** (Brevo tracks clicks and can't be told not to: H-116, T-35): none go out. The job tries 3 times within seconds. Did Resend refuse (5xx, 429, no connection), it waits 5 minutes, then longer each time, and mails a new link once Resend answers (`email.password_link_delayed` at each wait, deduplicated); nothing to do. 2 h after the request, or after any other error (a timeout: the mail may have arrived), it dead-letters (`health.failed_jobs`). Re-run from the System page within the 2 h it mails a new link; later it fails again on purpose, and the person asks again. At Resend's daily limit (100) that means no password links until Resend's own reset.
- **`quota.email` (≥ 70% of the daily cap)**: the drop order runs by itself (§35); check what is sending (logs `kind`) and stop any non-critical bulk send. Ops alerts and sign-in/security mail are never dropped (ARCHITECTURE §10). The daily counter resets at UK midnight.
- **`quota.email_resend` (≥ 70% of this environment's share of Resend's 100 a day)**: password links need Resend. Mail without a one-time link (notices, alerts, reminders, the weekly email) already goes through the other provider first; at 100% of the share sign-in, invite and two-step links do too. Check what is sending; the two shares (`infra/deploy/<env>.env`) never add up to more than 100 once launched (T-27).
- **`quota.email_month`**: an alert only (the drop order is daily). At Resend's monthly limit Resend refuses and sends fail over to Brevo (above), except password links, which then stop; look at what grew this month.

## 11. Free-tier quota exhausted

**Alert:** `quota.sentry`, `quota.email`, `quota.email_month`, `quota.r2_storage`, `quota.r2_ops`, `quota.uptime_monitors` (health monitor emails); Actions minutes: the scheduled `budget-alert` job, which opens the `scheduled-ci` issue at 70%.
**Owner:** developers.

| Service | What happens | Do |
|---|---|---|
| Sentry (5,000 errors/month) | Sentry drops events over quota; errors stay in the host logs; our per-process cap (30 per 10 min) limits a crash loop; browser errors have their own budget (20 per 10 min, `SENTRY_BROWSER_DAILY_CAP` per day) | Fix the noisy error first; lower `SENTRY_ERROR_SAMPLE_RATE` if needed; never pay without a DECISIONS entry + human approval |
| R2 (10 GB) | Overage is billed per GB — backups must **never** stop | Prune old uploads/derivatives; accept a small bill; record it |
| R2 operations (`quota.r2_ops`) | Class A/B operations over the free tier are billed per million (cents) | Look for a loop listing or writing objects (worker logs, a sweep run too often); fix it; accept the small bill |
| Email (`quota.email`, `quota.email_month`) | Daily: the drop order sheds the weekly owner email and plan reminders first; sign-in, security mail and ops alerts are never dropped. Monthly: alert only; at Resend's limit Brevo takes over, except for password links (§10) | §35; a month that keeps reaching 70%: DECISIONS + the client (Resend Pro, ARCHITECTURE §10) |
| UptimeRobot (50 monitors, `quota.uptime_monitors`) | No new monitors until one is removed; the health job's mail keeps alerting | Remove an unused monitor first |
| GitHub Actions | Scheduled workflows pause at 80%; push CI continues. A public repository is unbilled and reads "ok" | `pnpm ci:usage` (its job count is time-boxed: an unfinished count reads at least `warn`, DECISIONS 21 Dec); postpone scheduled runs |

## 12. Disk nearly full

**Alert:** `health.disk` (≥ 80%; §1).
**Owner:** developers.

`health.disk` at 80%.
1. `df -h`, `docker system df`; largest: Postgres volume, `pg_wal` (WAL archiving stuck? → `health.backup`), Docker logs (rotation should cap them, §15), old images (deploy keeps 3).
2. `docker image prune` (keeps tagged releases), clear old build cache; never delete files inside the Postgres volume by hand.
3. **Worked when:** usage below 80% and the alert stops.

## 13. Cloudflare Tunnel down

**Alert:** UptimeRobot "down" on the health monitors while the containers are healthy on the host; `health.synthetic`; `health.origin_firewall` for the origin lock.
**Owner:** developers.

*(P0-15)* Site unreachable from outside, UptimeRobot alerts, but the containers are healthy on the host.
1. `sudo docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' moz-<env>-cloudflared-1` (healthy = connected to Cloudflare); Cloudflare dashboard → Zero Trust → Tunnels: connector status. The container logs only fatal errors on purpose: at error level cloudflared writes a failed request's whole URL, sign-in token included. Never raise the level on a host that serves people.
2. Restart `cloudflared` (`sudo docker restart moz-<env>-cloudflared-1`). If the tunnel token was revoked or leaked: create a new token, update the GitHub secret (where: §58), redeploy (§9).
3. **Worked when:** `https://<domain>/api/health/live` is 200 from outside and UptimeRobot recovers.

**Staging's closed origin (T-5, C-44):** nothing on the VPS publishes 443 or 80 any more, and the host firewall drops both for everyone, Cloudflare too. SSL/TLS mode stays **Full (strict)**. `health.origin_firewall` or a red System page row "Origin firewall": `sudo moz-origin-firewall check`, `journalctl -u moz-origin-firewall-refresh`.
- **The firewall's mode** (§54): `sudo moz-origin-firewall mode` → `open` (Cloudflare's ranges reach 443; only for a release that publishes it) or `closed` (nobody does, staging is served by its Tunnel; how it stays). Closed while DNS still points at the VPS = 522 for everyone: `sudo moz-origin-firewall open` (only while a release that publishes 443 is running; once §54 step 10 is done, opening it helps nobody: repair the Tunnel, §13).
- **Worked when:** the deploy's smoke (200 via the hostname) and its direct-IP probes (curl exit 28 on 443 and 80) both pass.

## 14. Full VPS rebuild

**Alert:** none of its own (every UptimeRobot monitor down and `health.synthetic` with the host unreachable, or a decision that the host can't be trusted).
**Owner:** developers (the Hostinger account needs its holder).

*(P0-15, P5-12 step K; rehearsed on 23 Dec 2026 on a local VM with generated data, the run with a real dump is still to come: `docs/plans/p5-12.md` "Step K")* When the VPS is lost or untrustworthy. RTO target 2 h, RPO 5 min. The database goes back **before** the first deploy, so the release starts on it. Do steps 2 and 4–8 for each environment that was on the host, production first.
1. New Hostinger VPS (UK, Ubuntu 24.04), add both developers' SSH keys (HUMAN_TASKS H-06). If the old host was attacked rather than lost, do §57 first: every secret that was on it counts as leaked (§58).
2. Harden it from a checkout of this repo: `scp -r infra root@<new ip>:/root/moz-infra`, then `ssh root@<new ip> bash /root/moz-infra/host/harden.sh` (a few minutes; safe to repeat). Root can't log in afterwards. As your own user: `scp -r infra <you>@<new ip>:moz-infra`, then `ssh <you>@<new ip> sudo moz-deploy init-env <env>`. A new host trusts the first backup endpoint it is sent, so give it the right one now, before any Deploy: `ssh -t <you>@<new ip> sudo moz-deploy pin-backup <env>` and type the R2 S3 endpoint from the Cloudflare dashboard (§6 "The pinned R2 endpoint").
3. **At once, beside step 4: point CI at the new host.** First pause staging, because a push to main deploys it and a release must not start before the restore: `gh variable set STAGING_DEPLOY_PAUSED --body true`. Then one commit on main that changes `VPS_HOST` in `.github/workflows/deploy.yml` and the address in `infra/rehearsal/isolate.sh`, and replaces the line in `infra/host/known_hosts` with the new host's key (`ssh-keyscan -t ed25519 <new ip>`, compared with the fingerprint in Hostinger's console). It needs its green CI run (about 30 min), and only this commit or a later one can be deployed: an older one expects the old host's key.
4. **Restore the database** from a laptop with an encrypted disk, `R2_RESTORE_*` exported and the key copied as for `backup:verify` (§6):
   ```
   pbpaste | pnpm exec tsx scripts/restore-host.ts --ssh <you>@<new ip> --env <env> --key-file - --target-time latest
   ```
   `latest` replays everything archived; give a time with a zone instead when data was damaged at a known moment, and always when the backup token may have leaked (§6 "A complete copy or forgery can PASS"). It must end in `restore-host: PASS`, with the time of the last commit restored: note it, that is the **restore point**. When it says "no commit in the archived WAL" instead, the restore point is the base backup's end: right for a new or idle database; on one in use the archive had stopped, so what was committed since is missing (look for a newer copy before you deploy). On FAIL or Ctrl-C it removes the volume it was filling. If the laptop itself died half-way, `sudo docker volume rm moz-<env>_pgdata` on the host and start again. An existing volume is refused, so never deploy first.
5. Deploy the commit from step 3 (§4: production by its tag; staging after `gh variable set STAGING_DEPLOY_PAUSED --body false`, by hand with its SHA). The release sets the new host's database passwords, runs any migration still missing and starts web, worker and edge.
6. Replay the outbox (§6 step 4), from the restore point minus 10 minutes. If `BLIND_INDEX_KEY` was rotated after the restore point, run `keys:rehash` too (§62 step 5).
7. Traffic: behind the Tunnel (§54) `cloudflared` starts with the existing token and the tunnel moves by itself, no DNS change. Staging before its cut-over: change its proxied A record to the new address in Cloudflare. Staging after it, when its release publishes no 443: `sudo moz-origin-firewall close` on the new host before step 5, or the release is refused.
8. Backups are off on a new host until you switch them on: `sudo moz-backup wal-on <env>` (it takes a base backup), then `sudo moz-backup run <env>`.
9. **Worked when:** §4's checks pass from outside, `sudo docker exec moz-<env>-worker-1 node cli/integrity-check.mjs` reports no open issue, and the System page shows a fresh dump, base backup and WAL archive. Tell the client what was lost (from the restore point to the failure).

Times from the rehearsal (generated data, 9 MB to restore): 7 min 46 s from a bare machine to a green smoke check, of which hardening 1 min 28 s, building and loading the images 4 min 15 s, the restore 10 s and the release 58 s. Add ordering the VPS, step 3's CI run and the download of a real-size database.

## 15. Logs

- JSON lines (pino) from every container: `docker compose logs --since 30m web-1 | jq 'select(.level >= 50)'`. Search a request with `jq 'select(.requestId == "<id>")'` (the id is in Sentry and in the alert email).
- Never logged: tokens, cookies, emails, phone numbers, codes (redaction, SECURITY §12). Better Auth's own logs go through the same logger (`src: "better-auth"`).
- Repeated identical worker errors (e.g. Redis down) are logged once per 30 s per queue with `repeated: n`, so an outage doesn't flood the log.
- **Postgres statement logging stays off** (`log_statement=none` in the compose files; `log_min_duration_statement` unset). Before turning on any statement or slow-query logging, even briefly, first set `log_parameter_max_length=0` and `log_parameter_max_length_on_error=0` (`ALTER SYSTEM` + reload), so bound values (for example `customer_confirm_adult(year, month)` arguments or a phone number) never reach the server log; leave both at 0 afterwards (P5-07, FOLLOWUPS L312; DECISIONS 14 Dec "P5-07 step B").
- **What the journal does hold (IC-4):** no customer's name, email, phone number or IP address (redaction above; Caddy's own error lines drop the IP, headers and query string, `log default` in both Caddyfiles). The host's services write to the same journal: sshd and fail2ban log our own user names and IP addresses, and the IP address of anyone who tries to sign in to the server. Postgres runs with `log_error_verbosity=terse`, so a refused insert doesn't log the value (`DETAIL: Key (email)=(…)`).
- Retention (P5-12, C-315; IC-4; COMPLIANCE §2.6 "Application logs — 180 days", asked for by India's CERT-In; one journal serves both environments and every country): every container logs to journald (Docker's `journald` driver, `infra/docker/daemon.json`; `docker compose logs` works as before), and journald keeps 180 days (`MaxRetentionSec=180day`, files closed daily, `SystemMaxFiles=1000` because the default of 100 files would end it at about 100 days, `SystemMaxUse=24G` as the disk backstop; `/etc/systemd/journald.conf.d/60-moz.conf` from `infra/host/files/journald/`). Caddy's access log rolls daily and at 50 MiB and keeps 4320 h, at most 200 files (`infra/caddy/common.caddy`).
- Size, measured on the server 29 Dec 2026: a normal day writes 24 to 336 MB, mostly under 100 MB; one spike day 2.5 GB; the disk is 193 GB, 7% used. 180 days are about 18 GB.
- Check: `sudo journalctl -q -o short-iso | head -1` (the oldest line, no older than 180 days), `sudo journalctl --disk-usage`, `ls -l --time-style=long-iso /var/lib/moz/<env>/caddy-logs/`. The driver change applies to a container when it is next created (every deploy recreates them).

**From 30 to 180 days on the server (IC-4; done 31 Dec 2026, 01:43 IST: `harden: 1 change`, the oldest entry stayed 24 Dec, journal 2.4 GB).** Only after the release with the 180-day Privacy Policy is live, at a quiet hour. Caddy's and Postgres' part comes with that Deploy (Postgres restarts once); this step is the journal only.

*Undo, read first.* It **deletes every log older than 30 days** (and beyond 8 GB) the moment journald restarts, for good, so not while an incident is open. Rolling the release back does the same to Caddy's access log files.
```
ssh -t <you>@<host> 'sudo cp /root/60-moz.conf.before-180 /etc/systemd/journald.conf.d/60-moz.conf && sudo systemctl restart systemd-journald'
```

*The step.* **Only with a `harden.sh` from a checkout that holds `wip/P5-12`'s changes: without them it removes an SSH key.**
```
git fetch origin && git diff --exit-code origin/wip/P5-12 -- infra/host/files/admins && echo KEYS-OK   # no KEYS-OK: stop
grep MaxRetentionSec infra/host/files/journald/60-moz.conf                                             # 180day
pnpm parallel staging freeze "IC-4: logs kept 180 days"
ssh -t <you>@<host> 'sudo cp /etc/systemd/journald.conf.d/60-moz.conf /root/60-moz.conf.before-180 && sudo journalctl -q -o short-iso | head -1 | cut -c1-25'
scp -r infra <you>@<host>:moz-infra-180
ssh -t <you>@<host> 'sudo bash moz-infra-180/host/harden.sh'
ssh -t <you>@<host> 'systemd-analyze cat-config systemd/journald.conf | grep -E "^(Max|System)"; sudo journalctl -q -o short-iso | head -1 | cut -c1-25; sudo journalctl --disk-usage; df -h /'
pnpm parallel staging open
```
Keep the current SSH session open until a second one signs in. **Worked when:** the config shows `180day`, `24G` and `1000`, the oldest entry is the same as before the step, the disk is under 80%, both developers can still sign in, and staging's health is green.

## 16. Demo accounts on staging

**Alert:** none (a planned task: before a demo or after `db:seed --reset`).
**Owner:** developers (run in your own terminal, never through Claude).

*(P0-16, H-36)* Sign-in details are derived on the host, never stored. Run in **your own terminal** (never through
Claude), then copy the output into the password manager entry "Moz Rewards staging demo accounts":
```
ssh <you>@72.61.17.208
sudo docker exec moz-staging-worker-1 node cli/demo-credentials.mjs           # emails, passwords, TOTP keys/URIs
sudo docker exec moz-staging-worker-1 node cli/demo-credentials.mjs --codes   # the current 6-digit codes (30 s)
```
Customers sign in by email link (the shared inbox, `inbox+moz-…@`); staff and admins with password + code.

**Demo reset off while TEMPORARY T-23 is open (DR-02, 17 Dec 2026):** staging holds the client's demo shops, so `moz-deploy` has `DEMO_RESET=off`: `init-env staging` disables `moz-seed-reset.timer` and `seed-reset staging` refuses; never run `db:seed --reset` on staging until P6. Every release still runs the non-reset demo seed (idempotent): a demo shop deleted by hand comes back on the next deploy. The rest of this paragraph applies again from P6. **Demo reset (C-38):** `moz-seed-reset.timer` runs `moz-deploy seed-reset staging` every Monday 04:30 (London): the demo
shops and accounts are deleted and re-created (same passwords/keys), then the demo sign-in check runs (the owner's
password alone must give the two-step challenge and no session; `/two-factor/enable` must answer 401). Every staging
release runs the same check. **Before a demo**, reset by hand: `sudo systemctl start moz-seed-reset` (waits until done),
then `sudo journalctl -u moz-seed-reset -n 20` ends with `seed-reset staging: done`. Failure → the journal names the step;
a failed check means a password-only sign-in path exists: stop the demo prep and fix it first.
**Worked when:** each account signs in and lands in its own portal. The presenter's step-by-step demo script is `docs/DEMO_GUIDE.md`.
**Seed changes reach staging only through a reset:** a plain `pnpm db:seed` (every release) inserts the demo shops with
`onConflictDoNothing`, so shops that already exist keep their old rows (e.g. Brew & Bloom without the photos a later
seed added). After a release that changes the demo data, run the reset above before the next demo.

## 17. Shop-code lookups (`/s/<code>`)

**Alert:** none (found by a shop's or customer's report of the 429 page, or 429s in the Caddy log, §15).
**Owner:** developers.
**Our limit is the real control (P1-02, C-15):** 60 lookups per minute per client IP (the address Caddy saw, never a
client header), in redis-queue (`shop-lookup` key). Over the limit → a friendly 429 page with `Retry-After`; no
database read. It **fails open** (a public page): with Redis down, landings still render and only this limit is off.
Shop data is cached 60 s in redis-cache (`shop-landing:v1:<CODE>`); every shop update or status change deletes the key,
so a suspension shows at once (worst case 60 s if the delete itself failed). HTML is always `private, no-store`.

**Cloudflare backstop (H-46, free plan, one zone-level rule):** Security → WAF → Rate limiting rules → create
`moz-shop-lookup`: expression `starts_with(http.request.uri.path, "/s/")`, characteristics **IP**, **50 requests per
10 seconds**, action **Block** for 10 seconds. It is deliberately much looser than ours (≈ 300/min), so a shop's Wi-Fi or a
mobile network sharing one address is never blocked by Cloudflare; it only stops floods before they reach the VPS.
**Not in place yet (H-46 open):** the zone had no rate-limiting rules on 7 Dec 2026 (human's dashboard), so today our
limit is the only one on `/s/*`; nothing Cloudflare-side answers a lookup flood with 429 (KI-339).
- **Many 429s in the logs from one IP:** a scraper walking codes; nothing to do (codes are not secret, the page is public
  data). **From many IPs at once:** raise the Cloudflare rule's action to Managed Challenge for `/s/*` until it stops.
- **Customers report "Too many requests" at a busy shop:** check the IP in the logs; if it is the shop's own Wi-Fi, the
  60/min limit is too low for that site: record it in DECISIONS and raise `LANDING_LIMIT` (src/server/security/landing-limit.ts).

## 18. Rotate the data encryption key (`DATA_ENCRYPTION_KEY`)

**Alert:** none (a planned rotation, or step 1 of §9 after a leak).
**Owner:** developers.

*(P1-04)* Phone numbers (and every later `*_enc` column) are sealed with AES-256-GCM under `DATA_ENCRYPTION_KEY`;
each value stores the **key id**, which is derived from the key itself (`k` + 10 hex characters, `keyIdOf`), so an id
can never point at the wrong key, even across a rollback. A rotation adds a key; it never re-keys in place. Do it on
a key leak (§9) or on a schedule. One environment at a time, staging first.
1. **New key.** `openssl rand -base64 32` → password manager entry "Moz `<env>` data key `<date>`". Keep the old
   key's entry: you need it in step 2 and until the last backup sealed with it has expired (step 6).
2. **Secrets (human; the names here are the old, repository-wide ones: where and under which name is in §58 "Where",
   and while both places exist, each of the two goes into both before the next):** `DATA_ENCRYPTION_OLD_KEYS_<ENV>` = the **old** key
   (base64; if an earlier rotation's key is still listed, keep it after a comma), then `DATA_ENCRYPTION_KEY_<ENV>` =
   the **new** key. Set the old-keys secret first: a deploy started between the two steps then fails its boot check
   (the old key listed is still the current key) and aborts with the previous release serving, whereas the other
   order would boot on the new key without the old one and fail every read of an existing phone number.
3. **Deploy** (§4, or `gh workflow run deploy.yml` for staging). Web and worker now seal new values under the new id
   and still open the old ones. A malformed or repeated key fails the boot by name, the deploy aborts and the
   previous release keeps serving.
4. **Re-encrypt** (worker container: it has both keys):
   ```
   sudo docker exec moz-<env>-worker-1 node cli/keys-reencrypt.mjs --dry-run   # key ids in the keyring + rows per id
   sudo docker exec moz-<env>-worker-1 node cli/keys-reencrypt.mjs             # batches of 500, one audit row each
   ```
   **Worked when:** the last line is `keys:reencrypt: PASS, every value is on key id "<new id>"` and the `after` line
   shows only the new id. Copy the before/after lines into SESSION_LOG and write the new id next to the key in the
   password manager. Interrupted (Ctrl-C, container restart)? Run it again: at most one batch was rolled back and
   nothing is sealed twice. `STOPPED … not in the keyring` = rows sealed under a key you didn't list: find it in the
   password manager, add it to `DATA_ENCRYPTION_OLD_KEYS_<ENV>`, redeploy, run again (nothing was changed).
   `STOPPED … does not open` names the row: that value is damaged; restore it from a backup (§6), never delete it
   to make the job pass. `FAIL … still on an old key id` = a process kept the old keyring (a container not
   replaced): redeploy, run again.
5. **Drop the old key from the app:** delete `DATA_ENCRYPTION_OLD_KEYS_<ENV>` (or remove that key from the list; where: §58),
   redeploy, and run `--dry-run` once more: the keyring lists only the new id.
6. **Keep the old key in the password manager** until every backup taken before step 4 has expired (35 days,
   §6). Restoring an older backup needs it back in `DATA_ENCRYPTION_OLD_KEYS_<ENV>`, then step 4 again. After
   35 days, delete the entry and note it in SESSION_LOG.
- **Rollback during a rotation (§5):** safe. The key id comes from the key, not from the release, so an older
  release with the new key and the old-keys list reads both kinds of value and writes the new id.
- **Leaked key (§9):** do steps 1–5 at once; step 6 still applies, but the leaked key protects those backups no
  better than it did before, so also consider COMPLIANCE §2 for the data it sealed.
- Adding a new encrypted column: register it in `ENCRYPTED_FIELDS` (src/server/jobs/reencrypt.ts). The job refuses
  to run while any `*_enc` column is unregistered, and `tests/integration/key-rotation.test.ts` fails too.

## 19. Switch off the service worker (kill switch)

**Alert:** none (found by reports of stale or offline pages while online, or Sentry issues for a new worker release).
**Owner:** developers.

*(P1-14)* `public/sw.js` is served `Cache-Control: no-cache` and registered with `updateViaCache: "none"`, so every
visit re-checks it. If a worker release misbehaves (pages served from the offline shell while online, stale files),
replace the file's whole content with the version below, deploy, and keep it until a fixed worker ships:
```js
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) await caches.delete(name);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: "window" })) client.navigate(client.url);
  })());
});
```
Each phone drops the worker and its caches on its next visit (the offline card stops working until the fix ships).
Unregistering also ends the phone's push subscription: the app makes a new one on a later visit if notifications are
still allowed and the sign-in is the same; otherwise the customer turns them on again.

**A fix that can't wait for a tap** *(P5-02)*: a new version normally waits until the customer taps "Update available",
and then takes over. For a security fix set `URGENT_RELEASE = true` in `public/sw.js` and deploy: that version takes
over as soon as a phone has downloaded it with its offline page and files (if one of them fails to load, the phone
keeps the old version and tries again on a later visit; when that can't be accepted, use the kill switch). Set it back to `false` in the next release. The kill switch above needs no
flag (it calls `skipWaiting()` itself).

## 20. Integrity issues (reconciliation triage)

**Alert:** `integrity.issue`; `health.sweep` when the integrity run is late (§1).
**Owner:** developers.

*(P1-17, P1-18)* The nightly run (04:00 UK, `sweep:integrity-check`) compares each membership's ledger, replayed
through the loyalty engine, with its cached counters, and checks receipts, rewards and requests. It is read-only:
it records into `integrity_issues` and never fixes anything. One open row per check and entity; a later run that
no longer finds it marks it resolved. The System page lists them from P2; until then use the CLI or SQL.
1. **Run it now and list what is open** (worker container; read-only, safe any time):
   ```
   sudo docker exec moz-<env>-worker-1 node cli/integrity-check.mjs --show 20
   ```
   `PASS, no open issues` (exit 0) or `FAIL, N open issue(s)` with the oldest per check (exit 1). Exit 3: another
   run holds the lock (wait a minute). Locally: `pnpm integrity:check`.
2. **Triage by check** (ids only in the output; look the rows up as `postgres` in `moz`):
   - `membership_counters`: cached `progress`/`ingots` differ from the ledger (`ledgerProgress`/`ledgerIngots`).
     First suspect a write that bypassed the approval services (a manual SQL fix, a half-applied restore). On
     **staging**, demo members seeded before P1-17 have counters but no ledger: `pnpm db:seed --reset` there (§16)
     fixes them. On production: compare the member's ledger (`ledger_entries` by `membership_id`, oldest first)
     with their requests and receipts, decide which side is right, and correct it with a **new ledger row**
     (an adjustment, never an UPDATE of the ledger: it is append-only) or the counters, in one transaction, with
     a DECISIONS line. Tell the shop if a customer's balance changes.
   - `receipt_numbers` (a gap or a repeat in a shop's 1..n): never renumber (numbers are on customers' PDFs).
     A gap after a restore means receipts were lost with the restore window: note it in SESSION_LOG; it stays open
     as the record. A repeat is a bug: Sentry, fix the counter, keep both receipts.
   - `reward_redeemed_twice` / `redeem_not_zero`: a reward was given twice or a redeem moved gold. Read the
     `redemption_codes` and `redeem` rows for the reward; tell the shop owner; fix the code path before anything else.
   - `request_approved_twice` / `approved_without_ledger`: an approval wrote twice or not at all (the services make
     both impossible inside one transaction): treat as a bug (Sentry, the request's audit rows), then correct as
     for counters.
   - `approved_without_receipt`: an approved request has no receipt row 15 min later. Receipts are written in the
     approval transaction, so this also means a bypassed write or a partial restore; a missing **PDF** is not this
     check (§21).
3. **Worked when:** after the fix, step 1 prints `PASS` (the fixed issues show as `resolved`). Write the cause and
   the fix in SESSION_LOG.
- **The run itself is slow or missing:** `health.sweep` names `integrity-check` (late > 26 h, slow > 15 min). It
  pages by key; at 100k memberships it takes ~7 s locally (C-110, `pnpm test:scale`). Slow on the VPS means the
  database is starved (§12 disk, `docker stats`), not that the run needs a bigger limit.

## 21. Stuck outbox rows or receipt PDFs

**Alert:** `outbox.stale`, `outbox.lost`, `health.failed_jobs` (§1).
**Owner:** developers.

*(P0-18, P1-12, P1-18)* Every side effect (jobs, realtime events, emails, receipt PDFs) is an `outbox` row written in
the same transaction as the data; the relay inside the worker dispatches it to redis-queue and the worker marks it
complete. Alerts: `outbox.stale` (waiting > 2 min), `outbox.lost` (dispatched but gone from Redis, re-sent
automatically), `health.failed_jobs` (dead-lettered).
1. **See where rows are stuck** (`sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X`):
   ```sql
   -- waiting (never dispatched): the relay or redis-queue is down → §8, §7
   SELECT queue, job_name, count(*), min(created_at), max(attempts), max(last_error)
     FROM outbox WHERE dispatched_at IS NULL AND failed_at IS NULL GROUP BY 1, 2;
   -- dispatched but not complete after 10 min: the worker is stuck or the job keeps failing
   SELECT queue, job_name, count(*), min(dispatched_at)
     FROM outbox WHERE dispatched_at < now() - interval '10 minutes'
      AND completed_at IS NULL AND failed_at IS NULL GROUP BY 1, 2;
   -- dead-lettered in the last day (left replay and the sweeps)
   SELECT queue, job_name, count(*), max(last_error) FROM outbox
    WHERE failed_at > now() - interval '1 day' GROUP BY 1, 2;
   ```
2. **Waiting rows:** fix the worker (§8) or redis-queue (§7); the relay picks them up by itself. Many `attempts`
   with one `last_error` = Redis refuses writes (memory, AOF): §7.
3. **Dead-lettered rows:** read the error in Sentry (`where: job <queue>:<name>`) and fix the cause first. Jobs are
   idempotent, so once fixed, re-send the window they failed in: `node cli/relay.mjs --replay-since "<ISO time
   with zone>" --dry-run`, then without `--dry-run` (§6 step 4; dead-lettered rows are left out by design, so
   re-sending one needs a new outbox row written by the action that owns it, not an UPDATE).
4. **Receipt PDFs** (`pdf:receipt`): a receipt row always exists after an approval; only its file can be missing
   (`receipts.pdf_key IS NULL`). A download that finds no file queues a new render and answers "Your receipt is still being
   prepared. Please try again in a minute." (404 + `Retry-After`), so each download heals its own file. Many missing at once: check the private bucket (`S3_PRIVATE_*`
   credentials, H-08b) and the `pdf:receipt` failures in Sentry; after the fix, a download re-renders each one.
   `SELECT count(*) FROM receipts WHERE pdf_key IS NULL AND created_at < now() - interval '15 minutes';`
   **NFC tag batches** (`pdf:tag-batch`, *P2-16*): a batch whose producer lost admin owner/support before its job
   ran stays "Generating…" (a Sentry warning "Tag batch skipped"). Ten minutes after it started (or was last
   regenerated), Admin → QR & NFC shows "Regenerate" on it for an admin owner/support: they become its producer and
   a fresh job is queued, audited (`nfc_tag_batch.regenerated`, old and new producer). 10 an hour per admin.
5. **Worked when:** the three queries return no rows (or only rows you decided to leave), the System page shows
   outbox waiting 0, and a receipt PDF downloads.

## 22. SSE reconnect storms

**Alert:** none of its own (found on the System page's "Live connections (SSE)", 503s on `/api/sse/*` in the Caddy log, or Sentry for the release).
**Owner:** developers.

*(P1-10, P1-18)* Live updates use Server-Sent Events (`/api/sse/me`, `/api/sse/shop/<id>`) through Cloudflare and
Caddy to both web replicas. Built-in brakes: clients reconnect with exponential backoff and full jitter (1 s
doubling to 30 s, `src/lib/realtime/backoff.ts`); a deploy or shutdown sends each stream a jittered `retry:` before
closing; a full or stopping process answers 503 with `Retry-After` 5–15 s; caps per process are 5 streams per
user, 50 per shop channel, 2,000 in total (`REALTIME_CAPS`); over a per-user or per-shop cap the **oldest** stream
closes, so a looping tab can't hold more than its share. If Redis pub/sub is lost every stream gets `degraded`
and pages poll every 15 s instead.
- **Symptoms:** System page "Live connections (SSE)" jumping up and down; many 503s on `/api/sse/*` in the Caddy
  log (§15); web CPU high right after a deploy or a Redis restart.
1. **After a deploy or Redis restart** it settles by itself within ~1 min (the jitter spreads the returns).
   Watch the connection count fall back to its usual level; do nothing else.
2. **It doesn't settle:** find who reconnects. Caddy log by path and client (§15): one user or one shop with a
   loop → a client bug (a page re-opening its stream on every render): Sentry for that release, roll back (§5) if
   it came with it. Many IPs at once with no deploy → treat as abuse: Cloudflare → Security → WAF → rate limiting
   rule on `starts_with(http.request.uri.path, "/api/sse/")` (Managed Challenge, per IP), and remove it when
   it stops.
3. **Turn realtime down without an outage:** the pages work without it (they poll and refetch on focus). If the
   web replicas are overloaded, lower the total cap in `REALTIME_CAPS` and deploy, or restart one web replica at a
   time (`sudo docker restart moz-<env>-web-1-1`, wait for `/api/health/ready`, then `moz-<env>-web-2-1`): each stream gets `restart` and returns
   spread over 5–15 s.
4. **Worked when:** connection count steady, no 503 bursts on `/api/sse/*`, a staff approval reaches a customer's
   phone live again (Demo step 2).

## 23. Review help: on, off and the daily number

**Alert:** none (a setting the admin owner changes on `/admin/content`; `health.redis` if the daily count can't be read).
**Owner:** platform team (admin owner); developers for anything on the host.

*(P3-02, P3-02b)* "Help me write it" in the review sheet writes a short draft on our own server from the customer's
stars, phrases and note. Nothing is sent to any outside service and nothing costs money. Reviews never depend on it:
when it is off the button is hidden, and when a draft can't be made the customer types their own words.

**Turning it on or off:** the admin owner uses the "Review help" card on `/admin/content` (audited as
`feature_flag.set`). A moderator sees the card read-only. `FLAG_AI_REVIEW_HELP=false` in an environment forces it off
whatever is stored (the card then says so and locks its switch); `true` does nothing. Production stays off until launch (P5).

**Drafts per customer per day:** the same card (admin owner only, audited as `content.review_help_daily_update`),
1–20, 5 when none is stored. Counted per London day in redis-queue; the count is kept 48 h.

**Customers see "Review help is off right now" while the flag is on:** redis-queue can't be reached, so the day's
count fails closed (log line "Review help counter unavailable"). Fix redis-queue (`health.redis`); nothing else to do.

## 24. VAPID keys (Web Push): rotate or recover

**Alert:** `push.refused` with 403 from every push service (§1).
**Owner:** developers.

*(P3-07, SECURITY §7)* Each environment has its own pair: `VAPID_PRIVATE_KEY_<ENV>` and `VAPID_PUBLIC_KEY_<ENV>`
(worker env; the deploy job also builds the image with `VAPID_PUBLIC_KEY_<ENV>` as `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, so the
browser's key can't drift from the worker's pair). The private key
exists only in the GitHub secret and the host's worker env file (root, 0600): GitHub secrets can't be read back, so a
lost or leaked key is never recovered, it is replaced.

**Rotate (leak, or a key that is lost):**
1. Claude generates a new pair and sets the two secrets of that environment from a local file without printing them
   (`generateVapidKeys` in `src/lib/vapid-keys.ts`; `gh secret set NAME < file`, where: §58; then delete the file).
2. Redeploy (§4): the image is rebuilt with the new public key and the worker's env file gets the new pair. The worker
   refuses to boot if the pair doesn't match or a key is missing (`vapidKeyProblem`, env schema), so a half-done
   rotation fails loudly instead of sending with the wrong key.
3. Every existing subscription was made with the old public key: push services answer 403 for them. The app re-subscribes
   each device on its next signed-in visit (the client compares `subscription.options.applicationServerKey` with the
   current key); until then those devices get the inbox only. A 403 never deletes a subscription (security design MUST 4),
   so nothing is lost.
4. **Worked when:** the worker boots, a test push reaches a device that has visited since, and no 403 alert repeats for it.

**403 alerts from every push service at once** (no rotation in progress): the deployed public and private keys don't
match (e.g. one secret updated by hand). Re-run the rotation above for that environment.

## 25. Shop activation failures

**Alert:** none for a refused activation (the admin sees the error on the page); `health.failed_jobs` for its invoice PDF or email job.
**Owner:** platform team (admin owner or finance); developers for a failed job.

*(P2-09, P2-12)* An admin owner or finance activates an approved application on `/admin/applications/<id>`: one
transaction creates the shop, its plan and payment, the owner invite, the invoice (next gap-free number) and the outbox
rows for the invoice PDF and the "shop activated" email. Either all of it happens or none of it does, so a refused
activation never burns an invoice number or leaves half a shop.

**Refused at the button** (nothing was written; fix the cause and press Activate again):
- "Please confirm it's you with your authenticator app first.": the TOTP step-up is missing or used. A passkey-only
  admin can't activate until they add an authenticator app.
- "Set the invoice details first.": the platform's invoice details (`/admin/plans` → Invoice details, admin owner) were
  never saved (H-59 before the first real shop).
- "This email belongs to a member of the Moz Rewards team…": ask the applicant for another email.
- "That NFC tag is already registered to a shop." / "That isn't an NFC tag ID.": use a new tag; read the UID again.
- "This application has already been handled.": another admin acted first; reload the page.
- A rate-limit refusal (10 activations a minute per admin, fail closed): wait a minute; if redis-queue is down every
  admin write refuses (§7).

**After the activation (the outbox side):**
- **No owner invite email:** check the applicant's spam folder first, then the System page's failed jobs for
  `email:shop-activated` (§2). While the shop has no active owner, an admin owner or support can re-send the invite from
  the application page (20 an hour); the job mints a new link and the old one stops working. Once someone has joined as
  owner the button is gone, by design. Invites last 7 days; an expired one is re-sent the same way.
- **Invoice PDF missing:** see §26 (a download heals it).
- **Dead-lettered job** (`health.failed_jobs`): fix the cause, then an admin owner presses Retry on the System page
  (within 7 days; after that the job can't be re-run). A job that fails again because the admin who activated was
  removed: the invite is re-sent with the button above, the invoice PDF is re-made by a download (§26).

**Worked when:** the shop appears on `/admin/shops` as active, the owner accepts the invite and lands on the
dashboard, and the invoice downloads from `/admin/plans`.

## 26. Invoice re-issue: missing PDF, lost email, wrong invoice

**Alert:** `health.failed_jobs` for `pdf:invoice` or the invoice email; otherwise a shop's request.
**Owner:** platform team (admin owner or finance); developers for a failed job.

*(P2-09, P2-12; COMPLIANCE §2.6)* Invoices and payments are append-only money records: no one, not even the database
owner role through the app, can change or delete an issued invoice. Keep that in mind for each case:

- **PDF missing or failed:** a download that finds no file answers "This invoice is being prepared. Please try again in
  a minute." (409 + `Retry-After: 30`) and queues one `pdf:invoice` render per invoice per 10 minutes, so the next
  download usually works. Many missing at once: check the private bucket credentials (`S3_PRIVATE_*`, H-08b) and the
  `pdf:invoice` failures in Sentry, then download each again.
  `SELECT number, issued_on FROM invoices WHERE pdf_key IS NULL AND created_at < now() - interval '15 minutes';`
- **Invoice email lost:** the mail is sent once (`invoices.emailed_at` is claimed before sending, so a retry never
  sends twice). Don't try to re-send it: download the PDF from `/admin/plans` (owner or finance) and forward it to the
  invoice's billing email (the shop dashboard has no invoice list yet).
- **Wrong invoice** (wrong amount, VAT or details): correct it with a **credit note** against it (`/admin/plans` →
  the invoice → Credit note; admin owner or finance, fresh TOTP step-up). Credit notes have their own numbers, quote the
  original invoice's number, date and VAT rate, and never add up to more than the invoice. There is no button for a
  standalone replacement invoice: a new invoice is issued only by an activation or a renewal. If a corrected invoice is
  ever needed, credit the old one in full and raise it as a follow-up (don't edit the database).
- **Wrong invoice details on every invoice** (legal name, address, VAT number): the admin owner fixes them in the
  Invoice details card; invoices already issued keep the old snapshot (correct each one by credit note if needed).

**Worked when:** the PDF downloads, and a credit note shows under "Latest credit notes" with its own PDF.

## 27. Upload pipeline failures (shop photos, logos, banners, receipt photos)

**Alert:** `health.failed_jobs` (`images` queue) and `health.queue_lag` (§1); otherwise a shop's report.
**Owner:** developers.

*(P2-05, P3-04)* The browser uploads the original to the incoming bucket with a short-lived signed URL; the
`images` job checks and re-encodes it (sharp in a worker thread; offer banners render in a child process), writes the variants to the public bucket (served by
`cdn.`) or the private bucket (receipt photos), and deletes the original. Statuses: `issued` → `submitted` → `ready`,
or `rejected` (the file itself: `undecodable`, `type_mismatch`, `too_large`, `too_many_pixels`, `too_small`,
`animated`, `empty`, `gallery_full`) or `failed` (`stalled`, `shop_closed`, `scope_mismatch`). The hourly
`uploads-sweep` expires unused URLs, fails uploads still `submitted` after 1 h (`stalled`, original deleted) and removes
images nothing uses after 24 h.

1. **One shop says "upload failed":** find the row and its reason
   (`sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X`):
   ```sql
   SELECT id, purpose, status, reason, size, created_at, processed_at
     FROM uploads WHERE shop_id = '<shop id>' ORDER BY created_at DESC LIMIT 10;
   ```
   `rejected` = the file: ask for a JPEG/PNG/WebP photo, not animated, within the size shown. `failed/stalled` = our
   side: go to step 2.
2. **Many stalled or failed** (or `health.failed_jobs` for `images:*`):
   ```sql
   SELECT status, reason, count(*) FROM uploads
    WHERE created_at > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 3 DESC;
   ```
   Then: is the worker up and the `images` queue moving (§8, System page queues)? Storage errors in Sentry (`where: job
   images:…`): check the bucket credentials (`S3_*`, `S3_PRIVATE_*`) and the provider's status page. A thread or child
   process that runs out of memory shows as a crash in the worker log: check the worker's memory (`docker stats`).
3. **Images upload but don't show:** the variant is in the bucket but `cdn.` serves an error: check
   `S3_PUBLIC_BASE_URL` (web and worker env) and the Cloudflare rule on `cdn.` (`curl -I https://cdn.<domain>/public/…`).
4. Nothing to replay: a failed upload is never retried by hand. The shop uploads the photo again once the cause is
   fixed.

**Where the buckets are (H-08b, 12 Dec):** Cloudflare R2. Staging: `moz-rewards-staging` (uploads; custom domain
`cdn-staging.mozrewards.com` + the Transform Rule "cdn-staging headers") and `moz-rewards-private-staging` (CORS PUT from
the app origin, lifecycle `incoming-expiry` 2 days; never public). Names, region and CDN origin are in
`infra/deploy/staging.env`; the endpoint and the two bucket-scoped key pairs are GitHub secrets `S3_*_STAGING`
(rotate: new R2 token → `gh secret set`, where: §58 → Deploy). Production (H-141, 28 Dec): `moz-rewards-production` (custom domain
`cdn.mozrewards.com`, Transform Rule "cdn headers") and `moz-rewards-private-production` (same CORS, for the production
app origin, and lifecycle rules), named in `infra/deploy/production.env`; secrets `S3_*_PRODUCTION`. An upload with
these keys is proven only by the first production deploy.

**Worked when:** a new upload reaches `ready` within a minute and the photo shows on the shop's page.

## 28. Data requests: export (DSAR) and deletion

**Alert:** `dsar.failed`, `erasure.refused`, `erasure.overdue` (§1); the requests list is the daily signal.
**Owner:** platform team (admin owner and support), inside the one-month deadline; developers for a failed job.

*(P2-13; COMPLIANCE §2.7, PRODUCT §16–17)* The legal deadline is **one calendar month** from the request, or 30 days if that is sooner; log an emailed request the day it arrives (`due_at` on
the row). Open requests: Admin → Customers → Data requests (`/admin/customers/requests`, admin owner and support).

**Export:** the customer asks in the app (3 in 30 days), or an admin owner/support opens one on the customer's page.
The `exports:dsar-export` job builds one zip (`data.json`, a CSV per category, `about.txt`, receipt PDFs and photos)
in the private bucket; the customer gets an in-app notice and an email link (5 downloads, file deleted after 7 days by
the hourly `dsar-exports-sweep`).
- **`dsar.failed`** (§1): `too_large` (over 200 MB), `timed_out` (the job died; the sweep fails exports still pending
  after 2 h) or the admin who asked lost the role. Answer by hand before the due date: for `timed_out` or a lost role,
  open a new request from the customer's page (the job runs again); for `too_large`, contact the customer and send the
  data in parts, and keep a note of what was sent and when (never the data itself) in the support record.
- **Link expired or used up:** open a new export request; the old file is gone after 7 days.

**Deletion (erasure):** a deletion request waits for an admin owner: the customer's page → "Erase now", a TOTP
step-up bound to that account, and the customer's member ID typed to confirm. The `exports:customer-erase` job removes
or anonymises every row the retention schedule allows (the ledger, receipts and rewards keep anonymised entries),
deletes the stored files and sends "deletion confirmed" to the old address.
- **Refused at once:** the account is a shop's only active owner (ask the shop to transfer ownership or close the shop
  first) or an admin.
- **`erasure.refused`** (§1): the same reasons appeared after it was queued; nothing was erased, the request stays
  open. Fix the cause, then "Erase now" again before the due date.
- **Worked when:** the request shows completed, the customer can no longer sign in, and the customer's page shows the
  account as erased.

```sql
-- open requests nearest their deadline
SELECT kind, status, source, due_at, failure FROM data_requests
 WHERE status IN ('pending', 'failed') ORDER BY due_at LIMIT 20;
```

## 29. Retention purge alarm

**Alert:** `health.sweep` naming `retention`; `health.failed_jobs` for `scheduled:retention` (§1).
**Owner:** developers.

*(P2-13 step F; COMPLIANCE §2.6)* `scheduled:retention` runs daily at 04:15 (London) as the worker: it deletes rows
past their period in batches of 1,000 for each rule in `src/lib/retention.ts` (sessions, verifications, device
signals, closed requests, reveal logs, fraud flags, rejected applications, finished recoveries and data requests,
offers data, feedback, suggestions, push data…), drops whole `notifications` months past 12 months and `audit_logs`
months past 2 years, and flags inactive accounts for review (it never deletes an account). It stops starting batches
after 10 minutes; the next day's run carries on. The ledger, receipts and rewards are never touched, and a database
guard (`retention_delete_guard`) refuses any delete of a row that isn't past its period.

**The alarm is `health.sweep` naming `retention`** (§1):
- **late** (no successful run in 26 h): is the worker up and the `scheduled` queue moving (§8)? A run that errors retries
  and then dead-letters: read the error on the System page / Sentry (`where: job scheduled:retention`).
- **slow** (a run hit its 10-minute budget): a backlog (e.g. after downtime) or a slow statement. Look at the
  `system.sweep` audit row (`entity` `retention`) for each rule's count; a backlog shrinks over the next runs by itself.
  A count that stays high day after day means the purge can't keep up: look for lock waits in the worker log.
- **`retention: <table> row is not past its retention period`** in the error: the guard caught a purge rule deleting
  too early. That is a bug in the rule, never a reason to disable the guard. Stop and fix the rule (COMPLIANCE §2.6 is
  the schedule); until then the guard keeps the data safe and the job keeps failing on that rule.

Every run is idempotent and picks up where the last stopped, so a missed day needs no action beyond fixing the cause.
**Worked when:** the next run's `system.sweep` audit row shows counts and `health.sweep` stops naming `retention`.

## 30. View as shop: auditing what an admin saw

**Alert:** none (an audit question: a shop asks, or a review of admin access).
**Owner:** platform team (admin owner); developers for an audit export (§47).

*(P2-12; SECURITY §12)* An admin owner or support can open a shop's dashboard read-only from `/admin/shops/<id>` →
View as shop (a banner shows while it lasts). A view lasts 30 minutes, ends on Exit, sign-out, a new view or the admin
session's 2 h cap, and never allows a write: every write guard refuses under it, and invoices, plans and customer
exports aren't visible to it.

Every view is on record: `view_as.start` (entity `shop`) and one `view_as.page` per page opened (which area:
customers, offers, settings…). `view_as.end` is written when the view ended on Exit, by a new view, or when its
30 minutes were found to be over on the admin's next request. A view that ended because the admin's session went has
**no** `view_as.end` row: Sign out, a revoked session, a lost or changed admin role, or the clean-up of old sessions.
Its end is in `admin_view_sessions` only (step 2), as `signed_out`. To answer "who looked at shop X, and what did they see?":
1. `/admin/audit` (admin owner): filter Entity ID = the shop's id (all three actions carry it; pick one under Action to
   narrow) and the dates you need (up to a year in the viewer). Export to CSV (TOTP step-up, up to 92 days and 100,000 rows) to send to the shop or a
   solicitor.
2. The sessions themselves (start, end and why it ended):
   ```sql
   SELECT v.started_at, v.ended_at, v.expires_at, v.end_reason, u.email
     FROM admin_view_sessions v JOIN users u ON u.id = v.admin_user_id
    WHERE v.shop_id = '<shop id>' ORDER BY v.started_at DESC LIMIT 50;
   ```
   Nothing can be read after `expires_at`, so the view was over at the latest at the earlier of `ended_at` and
   `expires_at` (it also stops when the admin's own session reaches its 2 h limit, which these rows don't show):
   `signed_out` after `expires_at` is the session clean-up or a later sign-out, and an empty `ended_at` after it is a browser that was
   just closed.
3. A view with no `view_as.page` rows after its start opened no page. A view by someone who shouldn't have looked: treat
   it as an incident (§9 ground rules: contain first: remove or downgrade the admin on `/admin/team`, which ends their
   sessions and views at once).

**Worked when:** the audit rows and the sessions agree (each view's start appears in both, and its end too unless
`end_reason` is `signed_out` or still empty).

## 31. Staging load-test data left behind (P2-16)

**Alert:** none (after a staging load run that was cut short).
**Owner:** developers.

The load seed (shops prefixed for load tests, `@load.invalid` members, their sessions) exists only during a staging load run (`scripts/gate-staging-run.sh --load-seed`, DECISIONS 7 Dec "P2-16 M–S"). The wrapper removes it at exit, and a one-shot host timer `moz-load-seed-backstop` removes it 6 h later if that cleanup failed. **A host reboot drops that timer**, and the sessions refresh to 30 days on use (KI-329). So after a reboot or a killed run, from a VPS admin shell:

```
sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs remove
sudo docker exec moz-staging-web-1-1 rm -f /tmp/moz-load-tokens.json
sudo systemctl stop moz-load-seed-backstop.timer 2>/dev/null || true
```
`remove` prints counts only; a second run prints zeros. On the laptop, `rm -f ~/.cache/moz-staging/*` (the wrapper also clears it at its next start).

**Terminal closed during a run** (`gate-staging-run.sh` or `staging-fanout-run.sh`): the cleanup carries on, but nobody sees its result, so check it with `VPS_SSH_USER=<you> bash scripts/gate-staging-run.sh --cleanup-only` (safe to repeat).

## 32. Staging load-test IP exemption (P2-16 step N)

**Alert:** none (a planned step of a staging load run).
**Owner:** developers.

A load run comes from one laptop, so staging's per-IP limits on the public reads (`/s/<code>` and `/t/<id>`, `/offers*`, SSE connects, the member QR) would refuse it. While `LOAD_TEST_IP` + `LOAD_TEST_UNTIL` are set on web-1/web-2, refusals for exactly that IPv4 on those four scopes are let through and counted (log `load_test.ip_skips`, counts per scope only; boot sends a Sentry warning "Load-test IP exemption active"). Per-user, per-staff, per-shop, auth, mail and action limits, Turnstile and fail-closed on a Redis outage are untouched. Production refuses to boot with either variable.

- **On:** `scripts/gate-staging-run.sh --load-test-ip …` (operator's terminal, admin SSH) reads the laptop's IPv4 from Cloudflare (`/cdn-cgi/trace`), asks for the Cloudflare skip rule (H-83), then runs `sudo moz-deploy load-test-ip staging <a-b-c-d>`: a root-only `/etc/moz/staging/env/load-test.env` with an end 6 h ahead, web-1 then web-2 recreated and checked. k6 and sse-hold stop before sending load if Cloudflare sees another address.
- **Off:** the wrapper's exit runs `sudo moz-deploy load-test-ip staging off` (both replicas checked without it), then shop lookups until the app's own 429 is back. By hand: the same command from a VPS admin shell. Then delete the Cloudflare skip rule (H-83).
- **The address is the operator's own:** it shows in the wrapper's terminal and in the host's sudo journal (the dashed argument). Never paste that output into SESSION_LOG, PROGRESS or evidence files; quote the "active on…" / "removed from…" lines without it.
- **Backstops:** after its end the app ignores the values without a restart (a boot with an expired value logs and sends "…expired, ignored"); `moz-load-test-prune.timer` (every 15 min, Persistent) removes the file and recreates web once it is within 15 min of its end; `release` and `rollback` drop a stale file before web rolls (a valid one survives a deploy). Check: `sudo ls /etc/moz/staging/env/load-test.env` (absent = off); `sudo docker inspect moz-staging-web-1-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c '^LOAD_TEST_IP='` (0 = off; never print the values).

## 33. Push provider failure (Web Push)

**Alert:** `push.refused` (§1); otherwise customers report missing pings (the inbox still has every notice).
**Owner:** developers.

*(P3-07, P3-14; `src/server/jobs/push-dispatch.ts`, `src/server/notifications/push-status.ts`)* Push is best effort:
every notice also lands in the customer's inbox, so a push outage loses nothing but the ping.

- **How answers are handled:** 404/410 delete that device (the browser dropped it); 429 and 5xx back off, up to 5
  attempts (the job parks until the latest retry time); 400/403/413 and any redirect fail without retry or delete and
  raise **`push.refused`** once per job (ids and counts only). A send has a 15 s deadline (`network` answer).
- **`push.refused` with 403 from every push service at once:** the deployed VAPID pair doesn't match: §24 "403 alerts".
- **`push.refused` with 400/413 only:** a payload the service won't take (too big, malformed): look at the job's log
  line `push fan-out done` (counts per answer) and the latest deploy's change to the push payload; fix forward.
- **One push service down (5xx/timeouts for one origin, e.g. FCM or Apple):** nothing to do; retries cover a short
  outage, then those deliveries end as failed and the inbox still has the notice. Check the provider's status page.
- **Push alerts every hour:** quiet hours (21:00–08:00 UK) park marketing pushes on purpose; a burst at 08:00 is normal.
- **Worked when:** the next `push fan-out done` line shows `sent` > 0 and no new `push.refused` alert.

## 34. Announcement stuck in fan-out

**Alert:** none of its own (found by the owner's report or the stuck-row query below; `health.failed_jobs` for a dead-lettered `notifications:announcement`, `outbox.stale` if the relay is stuck).
**Owner:** developers.

*(P3-08; `src/server/services/announcements.ts`)* An owner's announcement goes out page by page (`status` `scheduled` →
`sending` → `sent`), each page in its own transaction behind `send_cursor`; the minute sweep `announcements-send` (and
"Send now"'s own `notifications:announcement` job) picks up anything due, including a half-sent one, and carries on
from the cursor, so nobody gets it twice. Offer notifications (`offer_notices`) work the same way.

1. **See it** (read-only; `sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X`): `SELECT id, shop_id,
   status, send_at, send_cursor, recipient_count, updated_at FROM announcements WHERE status IN ('scheduled','sending')
   AND send_at < now() - interval '10 minutes';` (and the same on `offer_notices`). Rows here are stuck.
2. **Is the worker running?** §8. The sweep logs `announcements sweep: due read failed` on its own failures.
3. **Is the outbox moving?** §21 (stuck outbox rows); a dead-lettered `notifications:announcement` is re-run from the
   System page.
4. **Plan wall:** a shop that became restricted/suspended/closed mid-send ends as `not_sent` with its slot freed and
   the owners told: that is not stuck.
5. **Never** edit `status` or `send_cursor` by hand: the cursor is what stops double sends. If a page keeps failing,
   capture the error from the logs and fix forward; the next sweep resumes.
- **Worked when:** the row reaches `sent` with `recipient_count` set, and members' inboxes show it (push may lag).

## 35. Email: provider failover and the budget near the cap

**Alert:** `quota.email`, `quota.email_month` (§1).
**Owner:** developers.

*(P0-19, P2-11, P3-12; `src/server/emails/budget.ts`)* The general outage steps are §10; this is what P2/P3 added.

- **Failover** (every mail but the password link, §10): Resend first, Brevo second, automatically per mail (`email provider failed; sending through the
  fallback`). Both down → critical mail (sign-in links, security notices, ops alerts) fails visibly and jobs retry with
  backoff, then dead-letter (re-run from the System page once a provider is back).
- **Mailjet in Brevo's place (H-153, T-35; built, not switched on).** First one test mail, in a terminal in the repo
  (`<sender>` = `EMAIL_FROM` of `infra/deploy/staging.env`; the key is typed, never shown or stored):
  `read -rs "K?key:secret "; EMAIL_FALLBACK_PROVIDER=mailjet EMAIL_FALLBACK_API_KEY="$K" EMAIL_FROM='<sender>' LIVE_TEST_EMAIL_TO='<your inbox>' LIVE_LINK_ORIGIN=https://staging.mozrewards.com APP_ENV=test APP_URL=http://localhost:3000 pnpm test:live -t "fallback email"; unset K`
  (bash: `read -rsp "key:secret " K`). It passes when the link's real target (copy link address) is exactly the address
  shown, with no Mailjet logo or one talha.syed accepts. Also look up first what Mailjet does past 200 mails a day: it must refuse, not queue (a queued
  sign-in link arrives expired). Only then, **and only when the environment's previous release already holds the Mailjet
  sender** (`release-previous`; an older one doesn't know `mailjet`, and a rollback keeps the env file, so it wouldn't
  start; keep Brevo's key until then), **in one release per environment:** the secret
  `EMAIL_FALLBACK_API_KEY_<ENV>` (`key:secret`; set just before its deploy: with the other provider configured the
  deploy refuses it), `EMAIL_FALLBACK_PROVIDER=mailjet`, both daily caps down to 300 together (Resend 100 + Mailjet
  200), `mailjet` off `TRACKS_LINKS` (this gives the password link its failover back, as T-35 plans; SECURITY's "Resend only"
  line and §10 here change with it, plus a DECISIONS line), Privacy Policy, register, ROPA, ARCHITECTURE §10, COMPLIANCE's
  processor table and SECURITY's key list. Then Brevo's key is deleted.
- **Budget (`EMAIL_DAILY_CAP` a UK day: staging 300 and production 100 until launch, T-27; the same Resend and Brevo accounts, 400 together;
  `infra/deploy/<env>.env`):** near the cap the classes are shed in order: `weekly` owner
  emails wait from **70 %** (and are paced at ≤ 150 a day; a week's mail still unsent at the next Monday batch is
  dropped for that week); plan `reminder`s are dropped from **80 %** (the dashboard banner still shows them);
  `deferrable` mail (data-request notices, staff invites, shop-account mail, `/join` confirmations) moves to the next
  UK day from **90 %**, never dropped; `critical` mail is never dropped or delayed, even past the cap.
- **`quota.email` alert (≥ 70 %):** check what is sending (log lines carry the `template`, never the address); a
  runaway sender is a bug to fix, not a cap to raise. Raising `EMAIL_DAILY_CAP` needs the other environment's
  lowered by as much, or the provider plan to allow it (free tiers), and a DECISIONS entry. Counters reset at UK midnight.
- **Worked when:** the next day's deferred mail goes out (logs `email sent` for the deferred templates) and the
  alert doesn't repeat.

## 36. Review help: kill switch and spend

**Alert:** none (a decision; the switch is the admin owner's card).
**Owner:** platform team (admin owner).

*(P3-02b)* Review help runs on our own server: no outside AI provider, no API key, nothing billed (DECISIONS 5 Dec
"P3-02b"), so there is no spend cap to watch. The **kill switch** is the admin owner's "Review help" card on
`/admin/content` (§23), or `FLAG_AI_REVIEW_HELP=false` in the environment, which forces it off whatever the card says.
Customers then don't see the button and write their own words; reviews never depend on it. A paid model would come
back only as a new adapter with its own budget, processor row and security review (DECISIONS "P3-02b").

## 37. Announcement fan-out 10k on staging (P3-14 criterion 4)

**Alert:** none (a planned staging test run).
**Owner:** developers.

*(P3-14; `scripts/staging-fanout-run.sh`, `scripts/lib/load-fanout.ts`; DECISIONS 9 Dec "P3-14 fan-out seed" / "fan-out
timer")* One announcement fanned out to 10,000 seeded members must complete in < 10 min, push + inbox only (zero email
outbox rows). SSH only: no HTTP load, so no Cloudflare skip rule and no `LOAD_TEST_IP` (§32). Needs this code deployed
to staging (the worker image's `cli/load-seed.mjs` knows `seed --fanout` and `fanout`). Best after 08:00 UK: before it,
quiet hours park the 100 push jobs (counted as settled; the inbox leg is the same).

1. **Freeze** (Claude): `pnpm parallel staging freeze "P3-14 fan-out 10k"`.
2. **Run** (operator's own terminal, key in ssh-agent):
   ```
   eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin
   VPS_SSH_USER=<your VPS admin user> bash scripts/staging-fanout-run.sh
   ```
   It seeds the fan-out shop with 10,000 opted-in `@load.invalid` members (worker container, `load-seed seed --fanout
   10000`, about 1–5 s), arms the 6 h backstop timer (§31), runs `load-seed fanout` (sends "now" as the shop's owner
   through the announcement service; the running worker fans it out; read-only polls every 5 s, a line every 30 s,
   hard stop at 15 min) and at exit always runs `load-seed remove` and stops the backstop. `FANOUT_MEMBERS=2000` for a
   smaller try. Ctrl+C stops it and still cleans up. **Ctrl+C or a dropped SSH link mid-run:** the `fanout` poll on the
   host may keep running up to its 15 min stop and the wrapper's `remove` may fail (or never run); the 6 h backstop
   timer removes the seed anyway, or run `VPS_SSH_USER=<you> bash scripts/gate-staging-run.sh --cleanup-only` once the
   poll has ended (step 4).
3. **Read the result:** `load-fanout: PASS 10000 members in <time> (limit 10 min 0.0 s)`, then the inbox, push job and
   `email outbox rows 0` lines (counts only: safe to paste into SESSION_LOG). FAIL lines say which check missed. Exit
   0 = PASS. A third run inside 7 days without a `remove` in between hits the shop's notice cap (2 per 7 days); the
   wrapper's own cleanup removes the shop, so each wrapper run starts fresh.
4. **Cleanup check:** the last lines show `load-seed: removed; left {"users":0,…}` (consent records and ledger rows
   stay, append-only, counted). Cleanup failed → `VPS_SSH_USER=<you> bash scripts/gate-staging-run.sh --cleanup-only`
   or the §31 commands (`remove` also removes the fan-out shop).
5. **Open** (Claude): `pnpm parallel staging open`; SESSION_LOG gets the PASS line.
- By hand (VPS admin shell): `sudo docker exec -e LOAD_SEED_ALLOWED=1 moz-staging-worker-1 node cli/load-seed.mjs seed
  --fanout 10000`, then `… fanout`, then `… remove` (§31).
- **Load offers for the k6 smoke (P3-14 step K, criterion 3):** `scripts/gate-staging-run.sh --load-seed` now runs
  `load-seed offers` after `seed` (worker container): it opts the scan shop's `@load.invalid` members in to its offers
  (a settings-change consent record each), sends `PRIVATE_OFFER_CAP` (2) private offers to segment `new` as the scan
  shop's load owner, and waits up to 2 min for the worker to deliver them. `load-offers: FAIL … deliveries` stops the
  run before k6 (worker down, or a seed older than this London month: `remove`, then `seed` again). Private, because
  staging has no storage for banners (KI-235). The smoke's `k6-claims: ok 0` = claim flow NOT VERIFIED. The launch
  mix (`tests/load/launch.js`, P5-11 profiles too) claims the same offers: run `offers` after `seed`, or its result
  says `flows skipped: claim`. `remove`
  deletes the offers, claims and codes with the shop; the consent records stay (append-only, §31).

## 38. Fraud monitor: flag review and actions (P4-08)

**Alert:** `fraud.flag` (§1); the Overview's "Fraud flags" tile; the daily review.
**Owner:** platform team (admin owner, support, moderator; money and team actions owner/support only).

**When:** a `fraud.flag` alert email (§1), the Overview's "Fraud flags" tile shows open flags, or the daily review.
Nothing happens to a customer, a team member or an award until an admin acts on the flag (DPIA: review first).

**Where flags come from.** Every rule runs in a `fraud` worker job after the action committed, so a failing rule never
blocks an award (it retries, then dead-letters: `health.failed_jobs`). One flag per rule and entity ever (a dismissed
flag isn't raised again for the same receipt, day or week). Rules and thresholds: `src/lib/fraud/rules.ts`; words on
the screen: `src/features/admin/fraud/view.ts`.

| Job | Rules (`rule`) |
|---|---|
| `fraud:award-check` (each approved award, from the approval's outbox row) | `award_over_shop_average`, `customer_daily_awards`, `staff_customer_weekly`, `award_same_device`, `award_to_team_member`, `referral_velocity` |
| `fraud:referral-screen`, `fraud:referral-flag` (P3-11) | `referral_self`, `referral_same_device`, `referral_unknown_code`, `referral_other_shop`, `referral_award_reversed` |
| `fraud:game-flag` (P4-07), `fraud:game-score-check` | `game_score_implausible`, `game_score_pattern` |
| `fraud:request-distance` (only when the customer tapped "Add my location" and was > 3.0 km away) | `request_far_from_shop` |
| `scheduled:fraud-device` (every 5 min, ≤ 500 new device signals a run; `health.sweep` if late) | `device_many_accounts`, `device_signal_cap` |

Device signals are the browser family and a keyed hash of the IP (`src/server/auth/device-signal.ts`), kept 90 days.
`FRAUD_DEVICE_FINGERPRINT` stays `off` (unset) in every environment: turning on the passive header fingerprint needs
the solicitor's yes first (decision H1, H-23) and the DPIA §7 text updated before the switch. Location (rule
`request_far_from_shop`) is asked only when the customer taps "Add my location" on that one request (decision H2);
the flag holds the rounded distance, never the position. A flag holds ids and numbers only.

**Who:** `/admin/fraud` is for the admin owner, support and moderator (finance sees nothing). A moderator dismisses or
confirms; the money and team actions are owner/support only. Limits: 60 flag actions an hour per admin (fails closed:
503, wait and retry; redis-queue down → §7), 300 reads a minute.

**Daily review (and within the working day for a high flag):**
1. `/admin/fraud` (Open tab, newest first). Filter by severity, rule, shop or date; the Overview tile links here.
2. Open a flag (`/admin/fraud/<flagId>`; the alert's `flagId`). It explains the rule in plain words, shows the
   evidence numbers, the linked shop, receipt and member (owner/support), and whether the receipt was reversed since.
3. Look for a pattern before acting: the same shop, team member or customer behind other flags (filter by shop).
   Low-severity device flags are often families or a shared phone; an `award_same_device` flag is medium when every
   shared key was seen only in the shop (shop Wi-Fi).
4. Decide, one outcome per flag (each writes a `fraud_flag.*` audit row; two admins at once → the second gets
   "already handled"):
   - **Dismiss** (note required, 1–500 characters; audit row only): a false positive.
   - **Confirm, no action** (optional note): real, but nothing to do.
   - **Reverse the award** (receipt flags only; preset reason; owner/support; a fresh authenticator code): runs the
     shop's own reversal core (`reverseAwardCore`, `src/server/services/approvals.ts`): floored at 0, the customer
     told, a referral it qualified flagged; already reversed by the shop → no second row. Shows "Reversal in
     progress" until the worker finishes, then "Award reversed".
   - **Suspend the customer** (owner/support; reason 10–500): the P2-13 account block, in the same transaction as
     the flag. Undo from the customer's admin page (Unblock).
   - **Suspend the team member** (owner/support; a fresh authenticator code): deactivates them at the flag's shop,
     ends their team sessions there and tells the shop's owners. An owner can't be suspended here: use Shops →
     suspend shop.
   - **Contact the shop** (owner/support; ≤ 500 characters, plain text, no customer names): an in-app notice
     (`fraud_review`) to the shop's owners with the message; the push says only that the team sent a message.
   - **Void the game** (game flags with a scored session; owner/support): the session leaves the leaderboard and the
     best score is recomputed. The game bonus is **not** taken back (decision H3; `voidSessionBonus` in
     `src/server/services/fraud-void.ts` is the one place a claw-back would go).
5. Never edit `fraud_flags`, ledger or team rows by hand (the ledger is append-only, ARCHITECTURE §4; the
   `fraud_flags_resolve_guard` trigger allows only the transitions above).

**Pending and failed actions.** Pending and failed flags are on the Confirmed tab. A reversal, staff suspension or
void runs as a worker job (`fraud:flag-reverse`, `fraud:flag-staff-suspend`, `fraud:game-void`; jobs in
`src/server/jobs/fraud-actions.ts`), normally within seconds:
- **Still "… in progress" after 10 min:** the outbox or worker is stuck (§21, §8); the action runs once they move.
- **"Action failed"** (the job's last attempt failed; audit `fraud_flag.action_failed`): read the error on the System
  page (failed jobs, `fraud:<job>`) or in Sentry (`where: job fraud:<job>`). Fix the cause, then an owner/support
  admin presses **Retry the action** on the flag (audit `fraud_flag.retry`; a reversal or staff suspension asks for
  the code again). The retry can only repeat the same action.
- **Still "… in progress" with a failed `fraud:<job>` on the System page** (the last attempt failed and the failure
  itself couldn't be written; alert `error.unexpected`, `where: fraud flag action_failed`): fix the cause, then an
  admin owner presses **Retry** on that failed job. **Don't discard it**: the flag has no button of its own while it is
  in progress, so the dead letter is the only way to finish it.
- **Retry fails again:** the fit no longer holds, and the error says why: the admin who asked lost owner/support (a
  current owner/support retries), the team member became an owner (Shops → suspend shop) or is no longer on that
  shop's team (nothing more to do), the receipt or game session is gone or no longer scored. Leave the flag as
  "Action failed" and note what you did in SESSION_LOG.
- **Contact shop** closes the flag at once ("Shop contacted"). If the notice never reached an owner by the job's last
  attempt, the flag shows "Action failed" with the message kept: fix the cause, then an owner/support admin presses
  **Retry the action** (no code; the same message, and the notice can't be sent twice). A `fraud:flag-contact` job that
  failed before this release left its flag at "Shop contacted": retry that one from the System page. "The shop has no
  active owner" in the error: give the shop an owner first. **After a code rollback past migration 0172** the old
  release can't retry a failed contact (the flag's Retry gives a validation error, the System page's Retry sends
  nothing); it works again once the newer release is back.
- Every step is in `/admin/audit` (admin owner): Entity ID = the flag id; the worker's finish is
  `fraud_flag.action_done` with the asking admin in meta.

**Rule `referral_award_reversed` (P3-11): accepted risk** (DECISIONS 4 Dec "P3 brief review: defaults where PRODUCT is
silent" (9), 6 Dec "P3-11 Refer a friend (step B)"; P3-D close security review L5). The owner (or the approver within
15 min) reversed the visit that qualified a referral. The reversal takes back only the visit's own gold. Both referral
bonuses stay on the ledger (the friend's `bonus_referral` row, key `<referral>:referee`, and the referrer's bonus-only
award, `<referral>:referrer`), and so does any reward they unlocked; the referral is flagged for review instead.
Exposure is bounded: one bonus pair per friend, at most `REFERRER_MONTHLY_CAP` (10) paid referrals per referrer per
London month, at most the shop's bonus (1–1,000 gold) each side, at one shop. Review: a one-off (a genuine mistake) →
Dismiss with a note. A pattern (the same referrer behind several flags, a `referral_same_device` or
`referral_velocity` flag) is referral farming → Contact the shop, and Suspend the customer if the owner agrees.

**How you know it worked:** the flag shows its outcome (Dismissed, Confirmed, Award reversed, Customer suspended,
Team member suspended, Shop contacted, Game voided), the Overview tile's open count drops, and the audit log has the
row. On staging the demo seed adds one flag per rule for practice (`seedFraudFlags`, `src/server/db/demo-fraud.ts`;
fixed ids, so a flag handled once stays handled, even after `pnpm db:seed --reset`).

**Flag latency on staging (target: p95 < 60 s from the award to its check).** On the host, inside
`pnpm parallel staging freeze`: `sudo docker exec moz-staging-worker-1 node cli/fraud-latency.mjs --make-awards 20`
(the image carries no `scripts/` or tsx; the bundle is staging-only, never in a production image; locally
`pnpm fraud:latency`) makes 20 awards at Brew & Bloom itself (the six
seed-only demo members ask, the demo staff account approves; each receipt reads "fraud:latency probe"; at most 5 per
member a UK day, so up to 30 a day) and measures exactly those; `pnpm fraud:latency` alone only reads the newest 20
awards. `--make-awards` refuses anything but `APP_ENV=staging`/`test` (production by name) and any shop but the demo
shop. FAIL "fewer awards made than asked" → a member hit the daily cap or has a request waiting: run after UK
midnight or `pnpm db:seed --reset` first. FAIL "the probe award went to awaiting_owner" → the demo staff member's
per-award limit was lowered below the probe's 100 gold (Team settings on staging; 13 Dec it was 50): reset the demo
(`sudo systemctl start moz-seed-reset`, §16) and run again. An award the probe can't approve (sent to the owner, or refused) is declined
as the demo owner (reason "other", note "fraud:latency probe: not approved…") before the run stops, so nothing waits
in the demo queue. Two things to expect (accepted for staging, P4-08 delta review L3+L5): the probe's awards are
audited as the demo staff member like any approval (only the receipt line "fraud:latency probe" marks them), and a
second `--make-awards` run in the same ISO week trips rule 3 (`staff_customer_weekly`: more than 5 awards by one team
member to one member): up to 6 medium flags and a `fraud.flag` alert email on staging. Dismiss them in the monitor
with the note "fraud:latency probe".

## 39. Broadcasts: cancel, stuck sends, resend, emergency stop (P4-09)

**Alert:** `broadcast.scheduled` (§1); `health.sweep` if the send sweep is late.
**Owner:** platform team (admin owner); developers when neither of us scheduled it (§9).

*(P4-09; `src/server/services/broadcasts.ts` (admin side), `src/server/services/broadcast-send.ts` (the send))* An
admin owner's platform broadcast reaches the team (owners and staff) of every shop whose plan is active, expiring or in
grace (PRODUCT §15, `platform-broadcast`): an inbox notice ("All" tab), a push to devices with push on, and the
dashboard banner until its last day. Never email. It goes out page by page (`status` `scheduled` → `sending` → `sent`,
100 shops per transaction behind `send_cursor`); the minute sweep `broadcasts-send` (and "Send now"'s own
`notifications:broadcast` job) picks up anything due, a half-sent one included, and carries on from the cursor, so
nobody gets it twice. Read-only SQL below runs in `sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X`.

- **`broadcast.scheduled` alert (§1)** is the tripwire for a hijacked admin owner account: every scheduled or "Send
  now" broadcast raises it (detail: `broadcastId`, `sendAt`, `adminId`). If neither developer scheduled it: cancel it
  (below) if it is still ahead, switch on the emergency stop if it is already sending, then treat it as a key/account
  incident (§9: revoke the admin's sessions and passkeys, rotate their authenticator). Expected ones need nothing.
- **Cancel:** `/admin/broadcasts` → Scheduled → Cancel. Any admin owner may cancel any scheduled broadcast while its
  send time is ahead (audited `broadcast.cancelled`). From its send time on, cancel answers "already sent or sending"
  (the database guard checks with its own clock): use the emergency stop instead. A scheduled broadcast can't be
  edited: cancel it and compose a new one.
- **Stuck in `sending`:** `SELECT id, status, send_at, send_cursor, shops_reached, recipients, updated_at FROM
  broadcasts WHERE status IN ('scheduled','sending') AND send_at < now() - interval '10 minutes';`. Rows here are
  stuck. Check, in order: is `broadcasts_paused` on (below; then it is paused, not stuck); is the worker running (§8;
  `health.sweep` names `broadcasts-send` when the sweep is late); is the outbox moving (§21; a dead-lettered
  `notifications:broadcast` is re-run from the System page). A page that keeps failing logs `notice send failed` (`kind: broadcast`,
  with the broadcast id): capture the error, fix forward; the next sweep resumes from the cursor. **Never** edit `status`,
  `send_cursor` or the counts by hand: the cursor and `broadcast_shops` are what stop double sends (the guard refuses
  most hand edits anyway).
- **Resend after a failure:** there is no resend. A failed page is retried by the next sweep from its cursor, and a
  shop already reached is never reached again (`broadcast_shops` primary key; notices deduped per person by
  `broadcast:<id>`). If a sent broadcast must reach shops that were not active at send time, or its text was wrong,
  compose a new broadcast (limits: 10 per admin per day, 5 scheduled at once).
- **Emergency stop (`broadcasts_paused`):** while the flag is on, the sweep and "Send now" do nothing; a send in
  progress stops at the next page boundary and resumes from its cursor when the flag goes off (cancel the row first if
  it must never finish: only possible while it is still `scheduled` and ahead). An admin owner sets it on
  `/admin/content` → **Platform switches** → **Pause broadcasts** (takes effect at the next page, no restart, audited
  `feature_flag.set` with `from` and `to`); the same switch off to resume. Only when no admin owner can sign in, as the
  database owner:
  `INSERT INTO feature_flags (key, enabled, description) VALUES ('broadcasts_paused', true, 'Emergency stop for
  platform broadcasts') ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();` and the same
  with `false` to resume. A hand write leaves no audit row: note who, when and why in SESSION_LOG / the incident note.
  Alternative: `FLAG_BROADCASTS_PAUSED=true` in the worker's environment file and restart the worker (the environment
  wins over the database; remove it and restart to resume).
- **Worked when:** the row reaches `sent` with `shops_reached` and `recipients` set, the audit log shows
  `broadcast.sent`, and a team member's dashboard shows the banner (push may lag).

## 40. Customers search index after a Postgres upgrade (P4-10)

**Alert:** none (after a Postgres major upgrade or an `unaccent.rules` change, or a report that search misses accented names).
**Owner:** developers.

- **When:** after a Postgres major upgrade, a change to `unaccent.rules`, or when the shop Customers search stops
  finding "Zoe" for "Zoë" (the index and `public.moz_fold` disagree).
- **Why:** `customer_profiles_full_name_fold_trgm_idx` indexes `public.moz_fold(full_name)` (NFKC, unaccent, lower;
  migration 0138). The function is declared IMMUTABLE, but its result depends on the server's Unicode tables and the
  unaccent rules; when those change, rows indexed before no longer match what a search folds.
- **Do:** as the migrator role on the host:
  `REINDEX INDEX CONCURRENTLY public.customer_profiles_full_name_fold_trgm_idx;` (no write lock; minutes on a large
  table). A failed run leaves an `_ccnew` index: `DROP INDEX CONCURRENTLY` it and run again.
- **Worked when:** `SELECT count(*) FROM customer_profiles WHERE moz_fold(full_name) LIKE '%zoe%'` matches the same
  rows with `SET enable_bitmapscan = off` and without.

## 41. Moderation backlog and a missed 48-hour review (P4-04)

**Alert:** none by email: the admin Overview's "past the 48-hour review time" tile and the "Past 48 hours" tab are the signal.
**Owner:** platform team (moderators; admin owner).

- **When:** the admin Overview says "N moderation items are past the 48-hour review time", or `/admin/moderation`'s
  "Past 48 hours (N)" tab is not empty. There is no email alert for it: the Overview tile is the signal, so the daily
  admin look includes it.
- **Why it matters:** every reporter is told their report is reviewed within `REPORT_REVIEW_HOURS` (48,
  `src/lib/moderation/policy.ts`; the acknowledgement, the Reporting and Complaints page). A missed review breaks a
  stated promise (COMPLIANCE §4, Online Safety Act complaints duty).
- **Do:** `/admin/moderation` (admin owner or moderator) → "Past 48 hours" first, oldest first; then the rest
  of the queue. Per item: approve, remove, warn, suspend or dismiss (what applies depends on the item kind; remove,
  warn and suspend need a reason the seller sees, 3–500 characters, and add a strike; the 3rd active strike suspends
  the seller from the marketplace once, automatically). Each decision tells the reporter the outcome and is kept as an
  Online Safety Act record for 2 years (COMPLIANCE §3).
- **A backlog that won't clear in a day:** decide items that look illegal or harmful first (search the queue for
  `prohibited_item` reports and keyword holds), then the rest by age. If listings keep arriving faster than they are
  decided, turn the marketplace off for a while (§45): open items, reports and appeals stay, nothing new is listed.
- **Never** edit `moderation_*` rows by hand: the actions table is append-only and the decision definers keep the
  strikes, suspensions and notices consistent.
- **Worked when:** the "Past 48 hours" count is 0 and the Overview line has gone.

## 42. Illegal content: take it down and keep the records (Online Safety Act)

**Alert:** none (a report, a keyword hold or a moderator's own find).
**Owner:** platform team (moderators; admin owner); developers to keep the records.

- **When:** a report, a keyword hold or a moderator's own find shows content that looks illegal (COMPLIANCE §4's
  prohibited list is wider: illegal is the subset that is a crime to offer, e.g. weapons, drugs, stolen goods, child
  sexual abuse material, terrorism).
- **Remove on sight:** a moderator who finds it outside the queue pastes the listing or seller link into "Open by
  link" on `/admin/moderation` (opens a queue item, audit `moderation.on_sight_open`) and decides **Remove** (a
  listing) or **Suspend** (a seller) at once, reason in plain words. The listing leaves the Market and search at once;
  the photo job then takes its public copy off `cdn.` (a photo keeps one only while its listing is active,
  `src/server/jobs/images-pipeline.ts`; C-217).
- **Clear Cloudflare's copy** (developers; always for illegal content): Cloudflare keeps a photo for about 2 hours after
  its file is gone, for anyone who has its exact address. Wait until the photo job has run (a removed listing or a
  suspended seller: about a minute; an account blocked on its own page: up to an hour, the uploads sweep), then Cloudflare → the domain →
  Caching → Configuration → Purge Cache → **Custom Purge** → Purge by **Hostname** → `cdn.mozrewards.com` (staging:
  `cdn-staging.mozrewards.com`) → **Purge**. It needs no photo address, so nobody opens the picture again; the other
  photos load afresh by themselves. Too early, and a visitor's request can put the photo back: purge once more. A
  browser that already showed the photo keeps its own copy; nothing on our side can remove that.
- **Keep the records:** never delete the listing, its photos or the moderation rows by hand. The removal keeps a
  snapshot of the listing (`moderation_snapshots`) and the decision (`moderation_actions`) for 2 years after the
  removal, the Online Safety Act records (COMPLIANCE §3); a seller's erasure cuts their id from them but keeps them.
- **Images of child sexual abuse:** don't download, copy, forward or screenshot them, even to report: remove at once,
  write down the listing id and time only, and report it to the Internet Watch Foundation (report.iwf.org.uk) and, if
  a child may be in danger now, to the police (999). Tell the client the same day.
- **Other crimes** (a threat to someone's safety, stolen goods with identifying details): remove, then the client
  decides whether to report it to the police (101, or 999 in an emergency); the route is the client's OSA
  illegal-content risk assessment (`docs/legal-templates/osa-risk-assessment.md`, still [CLIENT]/[SOLICITOR] until
  they complete it). A request for records from the police goes to the client and their solicitor, never answered
  from the laptop.
- **Worked when:** the listing answers "not found" to customers, the item shows Removed with its reason, the seller
  was told (with the appeal link) and the reporter was told the outcome.

## 43. Fraud: a high-severity flag (P4-08)

**Alert:** `fraud.flag` with "HIGH severity" in the subject (§1).
**Owner:** platform team (admin owner, support); developers if an account looks taken over (§9).

The everyday flag review is §38; this is the faster path for a **high** flag. High means: an award far over the
shop's average or a team member's many awards to one member (`award_over_shop_average`, `staff_customer_weekly` over
their high bounds), an award shared with a device seen outside the shop (`award_same_device`), an award to a team
member (`award_to_team_member`), a self-referral (`referral_self`), or a forged game score (`game_score_implausible`
with a forged-score reason). Grading: `src/lib/fraud/severity.ts`.

- **When:** a `fraud.flag` alert email with `severity: high`. High alerts go out past the daily alert ceiling
  (`urgent`); a flag whose own alert was lost to an email outage is raised again by the 5-minute device sweep once it
  is 10 minutes old (re-alert pass, P4-C close).
- **Do, within the working day:** open the flag (`/admin/fraud/<flagId>`), then filter the Open tab by its shop for a
  pattern. Then, as owner or support:
  - stop further harm first: **Suspend the team member** (a staff member awarding themselves or one member), or
    **Suspend the customer** (an account farming awards or referrals);
  - then **Reverse the award** (receipt flags; the shop's own reversal, customer told);
  - a shop **owner** behind it can't be suspended from a flag: Shops → suspend the shop, and tell the client;
  - an account that looks taken over (an admin, or an owner who says it wasn't them): §9 (sessions, passkeys,
    authenticator) before anything else.
- Every action is audited (`fraud_flag.*`); a failed action and its retry are in §38 "Pending and failed actions".
- **Worked when:** the flag shows its outcome, the related open flags at that shop are decided, and the incident note
  (SESSION_LOG or the client's) says what was done and why.

## 44. Game exploit: rewards paid for scores that weren't played fairly (P4-06, P4-07)

**Alert:** `fraud.flag` for the `game_score_implausible` / `game_score_pattern` rules (§1); otherwise a shop's report.
**Owner:** platform team (admin owner, support); developers for the game code.

- **When:** several `game_score_implausible` / `game_score_pattern` flags at once, a weekly board topped by scores
  no one could play, or a shop reporting game rewards it didn't expect.
- **1. Stop the payouts:** turn **`game_rewards` off**. Every reward is checked again at pay time, so queued ones
  stop too, and those bonuses are **refused for good** (turning it on again doesn't pay them); play and the boards go
  on. To also stop play (the Wallet game card and `/game` go; the game answers not found, and a game in progress can't
  submit its score): **`game_paused` on**. Both are on `/admin/content` → **Platform switches** ("Game rewards", "Pause
  Stack the Gold"): an admin owner, a confirmation, no code, no restart; the next request reads it, audited
  `feature_flag.set` with `from` and `to`. A stop works from any open page, however old.
  Only when no admin owner can sign in, as the database owner:
  `INSERT INTO feature_flags (key, enabled, description) VALUES ('game_rewards', false, 'Shop rewards for Stack the
  Gold scores') ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();` (and `'game_paused',
  true`). Or `FLAG_GAME_REWARDS=false` / `FLAG_GAME_PAUSED=true` in the web and worker environment files and a
  restart of both (the environment wins over the database, and the page then says so; game rewards can
  still be stopped there, everything else about that switch is locked). Neither leaves an admin audit row: note who, when and why. `FLAG_GAME_REWARDS=true` can't turn rewards on over a stored "off".
- **2. Clean the boards:** decide the game flags in `/admin/fraud` (§38): **Void the game** on each forged session
  takes it off the weekly board and recomputes that player's best. There is no button that resets a whole board;
  each board starts again every London Monday.
- **3. Rewards already paid** are **not** taken back by a void (decision H3: game gold stays). Taking it back is a
  new decision for the client (DECISIONS + `voidSessionBonus` in `src/server/services/fraud-void.ts`, the one place a
  claw-back would go), never a hand-written ledger row (the ledger is append-only).
- **4. Fix and reopen:** fix the cause (score validation `src/lib/game/`, test first), deploy, then `game_paused`
  off and `game_rewards` on, in that order (the same switches; or the statement with the other value, or the
  environment line removed and a restart). In production rewards can't be turned on, and read as off, while the Game
  Rules page is missing or still a draft (H-74; `gameRulesProblem`, `src/server/services/flags.ts`).
- **Worked when:** no new reward rows while `game_rewards` is off, the voided sessions are gone from the board, and
  after reopening a fair score pays as before.

## 45. Marketplace kill switch (P4-01, P4-05)

**Alert:** none (a decision: a flood of bad listings, a backlog §41 can't clear, a security problem, or an instruction).
**Owner:** platform team (admin owner).

- **When:** the Market must stop at once: a flood of illegal or scam listings, a moderation backlog that can't keep
  up (§41), a security problem in a Market page, or the client's or solicitor's instruction.
- **Do:** turn **`marketplace` off**: `/admin/content` → **Platform switches** → **Market** (an admin owner, a
  confirmation, no code, no restart; the next request reads it; audited `feature_flag.set` with `from` and `to`). A
  Redis outage doesn't stop it. If the switch is locked, `FLAG_MARKETPLACE` is set in the web environment file and
  wins: change it there. Only when no admin owner can sign in, as the database owner:
  `INSERT INTO feature_flags (key, enabled, description) VALUES ('marketplace', false, 'Marketplace: customers list,
  browse and contact sellers (the Market tab)') ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled,
  updated_at = now();`. Or `FLAG_MARKETPLACE=false` in the web and worker environment files and a restart of both.
  Neither leaves an admin audit row: note who, when and why in SESSION_LOG / the incident note.
- **What people see:** the Market tab leaves the navigation, and every Market page answers "not found" (a fresh page
  and a client navigation alike). Listings, reports, moderation records and blocks stay as they are, and the
  moderation queue keeps working. **Appeals stay open** (`/market/appeals/<id>` and the appeal action are not behind
  the flag: the Online Safety Act complaints duty; DECISIONS 12 Dec fu-A-p410a), so a seller told about a removal
  can still appeal.
- **Turning it back on:** fix the cause first. In production the flag can't be turned on (refused with the reason,
  and a server with it on won't start) while a marketplace legal page is missing or still a draft awaiting the
  solicitor's sign-off (H-74; `marketplaceLegalProblem`, `src/server/services/flags.ts`).
- **Worked when:** a signed-out and a signed-in customer both get "not found" on `/market`, the nav has no Market
  tab, and an appeal link from a removal notice still opens.

## 46. A shop asks to end a private offer early (H-79)

**Alert:** none (a shop's request to support).
**Owner:** platform team (support or admin owner).

A shop can send a private offer but has no button to end it early (human's decision (a), 14 Dec 2026). When a shop
asks support to stop one:
- **Check:** the request comes from the shop's owner or a manager (reply to the address on the shop account), and
  names the customer or the offer's title.
- **Do:** Admin → Moderation → **Live offers**, find the offer, **Remove**, give the reason "Ended at the shop's
  request". Removing it is audited and it can no longer be claimed; if the customer already claimed it, ask the shop
  to honour that claim.
- **Worked when:** the offer is gone from the Live offers list.

## 47. Audit log export and verification (P5-07, SECURITY §12)

**Alert:** `audit.export_lag`, `audit.integrity`, `audit.drop_refused` (health monitor emails).
**Owner:** developers.
- **What runs:** `scheduled:audit-export` hourly at :12 writes each finished UTC hour of `audit_logs` to the
  write-once audit bucket (`moz-audit-<env>` on R2 with a bucket lock rule, H-103; `moz-audit` in MinIO locally with
  object lock) as one hash-chained NDJSON object, `audit/<chain>/YYYY/MM/DD/HH.ndjson`: one line per row (every stored
  column, `meta` and `ip_hash` included) with `hash = sha256(prev ‖ "\n" ‖ row)`, then a manifest line (seq, hour,
  count, prev, first, last). `audit_export_batches` (append-only, contiguous) holds one row per object; the newest
  row's `to_at` is the **watermark**. An hour goes out only once it ends 5 minutes ago **and** before the start of
  the oldest open database transaction (a long transaction, e.g. a dump, holds the export back; it catches up, up to
  500 hours a run). `scheduled:audit-verify` daily at 05:40 walks the chain through the bucket's manifests and rebuilds
  every hour still in the database, byte for byte.
- **Alerts:** `audit.export_lag` (watermark > 3 h behind, or no bucket on production), `audit.integrity`
  (critical, past the daily ceilings: verify found a problem, an export found its object already there with other
  bytes, or a month's rows differ from what was exported), `audit.drop_refused` (the 04:15 retention job left a
  month past 2 years in place: `not_exported` or `count_mismatch`).
- **Check now:** `sudo docker exec moz-<env>-worker-1 node cli/audit-verify.mjs` (locally `pnpm audit:verify`): `PASS`
  or one line per problem (check, seq, object key; never row content).
- **Lag:** look for a long-open transaction (`SELECT pid, now() - xact_start, state, left(query, 60) FROM
  pg_stat_activity WHERE xact_start < now() - interval '1 hour'`), the bucket token (worker log "audit export"), R2
  status. Nothing to re-run by hand: the next hourly run catches up from the watermark.
- **`audit.integrity`:** treat as an incident (§1 security incident). Do not touch `audit_logs`,
  `audit_export_batches` or the bucket. `audit:verify` names the hour: `content_mismatch` = the database's rows for that
  hour differ from the locked copy (an edited, deleted or back-dated row); `chain_broken` / `object_unreadable` = the
  bucket's objects don't continue each other; `batch_row_mismatch` = the batch table was changed (the bucket is still
  the proof); `partition_missing` = rows of a month younger than 2 years are gone. The locked object is the original
  record: download it (R2 dashboard or `aws s3 cp`) for the investigation. `count_mismatch` from retention: the month
  stays until the cause is understood.
- **Retention:** objects are kept 25 months (R2 lock rule + lifecycle delete, H-103; COMPLIANCE §2.6); the audit
  month in the database goes at 24 months, only after its hours are exported (C-300). The batch rows are kept for good
  (the chain's anchors).

## 48. Break-glass admin account (P5-07, SECURITY §15)

**Alert:** `auth.break_glass_sign_in`, `auth.break_glass_failed`, `auth.break_glass_changed` (security alerts to both of us).
**Owner:** developers (the sealed credentials are in the password manager).
- **What it is:** one sealed admin **owner** per environment, for when no owner can sign in (lost passkeys and
  authenticators, an owner gone). Password + TOTP only (no passkey, exempt from the owner passkey rule); credentials
  live only in the password manager. Its session lasts **30 minutes** from sign-in, obeys the admin IP allowlist and
  shows a "Break-glass session" banner on every admin page. It has full owner rights.
- **Every sign-in alerts:** the sign-in writes an `auth.break_glass_sign_in` audit row and an `email:ops-alert` outbox
  row in one transaction (no row, no session); both developers get "security alert: auth.break_glass_sign_in" within
  a minute, one email per sign-in (never deduplicated). A wrong password or code (or the right ones from off the
  allowlist) sends "security alert: auth.break_glass_failed" the same way, with an `auth.sign_in_failed` row
  (`meta.breakGlass`): at most one email per 15 minutes, every failure still audited, and the next email's
  "suppressed" count says how many were folded in (a guessing run can't empty the email quota). `create` and
  `remove` each send "security alert: auth.break_glass_changed".
- **Sealed in the database:** its password, second factor, address and passkeys can't be changed from the web, nor
  the account deleted (migration 0143, triggers on users, accounts, two_factors and passkeys); its own session gets a
  403 on Change password. Only this CLI (moz_worker) changes it. It can't open or approve an account recovery.
- **An alert you didn't expect:** treat as a security incident (§1). Remove the account at once (below), revoke the
  sessions it made (`DELETE FROM sessions` happens in `remove`), read its audit rows on `/admin/audit` (filter
  "Sign-ins" and the user id from the alert), then create a new one with fresh credentials.
- **Sealed:** the team page lists it with a "Break-glass" badge and no Manage; role change, removal and 2FA reset are
  refused by the service and by the database (trigger `admin_members_break_glass_seal`: only `moz_worker`, the
  migrator and FK cascades may touch the row). It never counts as "another owner" for the last-owner rule.
- **Create (or rotate: remove first).** Laptop, in the repo (writes a new 0600 file; prints nothing secret):
  ```
  pnpm admin:break-glass generate --out ~/break-glass-<env>.json --email <break-glass mailbox for <env>>
  ```
  Import the file into the password manager (the `otpauthUri` is the TOTP field; H-105), then pipe it to the host and
  run `create` there (the password is hashed with Argon2id and the TOTP secret encrypted on the host, as `moz_worker`):
  ```
  ssh <you>@<host> "sudo docker exec -i moz-<env>-worker-1 node cli/break-glass.mjs create" < ~/break-glass-<env>.json
  rm -P ~/break-glass-<env>.json        # macOS; elsewhere shred -u
  ```
  `create` refuses a second break-glass account and an address that already has one. Then sign in once with it on
  the admin sign-in page to prove it works (the alert email arrives: that is the test of the alert path too).
- **Remove:** `ssh <you>@<host> "sudo docker exec moz-<env>-worker-1 node cli/break-glass.mjs remove --confirm"`:
  its sessions, second factor, passkeys and trusted devices, password and admin row go and the address is freed; the user row stays (renamed to a
  `@removed.invalid` address) for the audit history. Rotate yearly, and whenever anyone who could read it leaves.

## 49. Renewing security.txt (P5-07, RFC 9116)

**Alert:** none by email: `pnpm check` turns red 60 days before `Expires` (`src/lib/security-txt.test.ts`).
**Owner:** developers.
`/.well-known/security.txt` is served in production only; its `Expires` is the fixed `SECURITY_TXT_EXPIRES` in `infra/deploy/production.env`. The unit test `src/lib/security-txt.test.ts` turns `pnpm check` red **60 days before** it lapses. To renew: set a new date at most 365 days ahead (UTC, `YYYY-MM-DDT00:00:00Z`), check the contact mailbox still reaches both developers (H-107), commit, and deploy production. Check after the deploy: `curl -s https://app.mozrewards.com/.well-known/security.txt` shows the new `Expires`. A new contact address changes `SECURITY_CONTACT` the same way (the disclosure page reads it too).

## 50. Weekly ZAP, CodeQL alerts and SBOMs (P5-07, SECURITY §10)

**Alert:** a failed ZAP run opens the `scheduled-ci` issue; CodeQL alerts wait in Security → Code scanning (no email of ours).
**Owner:** developers.
- **ZAP** (`scheduled.yml`, Mondays 04:41 UTC, or *Run workflow* → suite `zap`): a passive baseline of staging past its basic auth (header built from `BASIC_AUTH_PASSWORD` of the environment `staging`, masked, sent to the staging host only). Only the counts (high / medium / low / informational, ZAP's exit code) appear in the run's **job summary**; no report is uploaded (public repo). A failed run opens an issue with no alert detail. To see the alerts, re-run the baseline from a laptop into the git-ignored `.artifacts/` (P5-07 step G command), fix test-first, or record an accepted risk in DECISIONS. The job is dormant while the `STAGING_URL` repository variable is unset.
- **k6 smoke** (Tue/Fri) runs only while the repository variable `SCHEDULED_K6` is `on` (`gh variable set SCHEDULED_K6 --body on`; delete it to stop). Off by default: load results are indicative (DECISIONS 8 Dec).
- **CodeQL** (`codeql.yml`: every push to main, Wednesdays, on demand) writes alerts to *Security → Code scanning* (write access only). A new alert: open it, decide true or false positive; a true one is fixed test-first like any finding of its severity (CLAUDE.md findings policy); a false positive is dismissed in the UI with the reason and a one-line DECISIONS entry.
- **SBOM:** each production deploy keeps `sbom-production-<sha>` (CycloneDX, components only) as a 90-day run artifact. Locally: `pnpm sbom:image <image>` → `.artifacts/sbom.cdx.json`. When a new CVE is announced, download the shipped release's SBOM and search it for the package.

## 51. Shop invoices and payment records: the 6-year removal (from 1 Jan 2034)

**Alert:** none (a calendar date: from 1 Jan 2034).
**Owner:** developers (or whoever runs the platform by then).

COMPLIANCE §2.6: shop invoices, credit notes and payment records are kept **6 years after the end of the financial year they belong to** (accounting), then removed. No purge rule does it: the rows are immutable by design (`src/server/db/schema/billing.ts`, `credit-notes.ts`) and the first production invoice (2027) can't reach the limit before 2034 (P5-12, C-316; `RETENTION_SCHEDULE` "runbook").

**First due 1 Jan 2034, then every January** (a calendar reminder for both developers):
1. Confirm the platform's financial year end with the client's accountant, and that no record is under a hold (an HMRC enquiry, a dispute, a solicitor's request). Held records stay; note them.
2. List what is due: invoices and credit notes whose financial year ended more than 6 years before today, their payment rows, and their PDFs in the private bucket (`invoices/`, `credit-notes/`).
3. The first run writes and reviews the removal as a one-off, owner-role script (the immutability triggers refuse ordinary deletes), tested on a staging copy first; later Januaries re-run it. Each run is audited (one audit row per run with the counts) and noted in SESSION_LOG.
4. Re-run the integrity check (§20); invoice numbering stays gap-free for the years kept.


## 52. Synthetic checks (P5-12 step D; DECISIONS "P5-12 step D")

**Alert:** `health.synthetic` (a check failed, or none ran for 30 min).
**Owner:** developers.

Every 10 minutes `moz-synthetic@<env>.timer` runs `moz-deploy synthetic <env>`: a one-off worker container on the current release loads `/`, `/sign-in`, `/staff/sign-in` anonymously and `/wallet`, `/offers` with a 15-minute session of the sealed test account (`synthetic-check@mozrewards.invalid`, migration 0144), through the **public** URL (Cloudflare, then the Tunnel or the origin). It writes `synthetic:check` (or `-failed`) and one `synthetic.check` audit row; **health.synthetic** mails both developers on a failure, or when nothing has passed for 30 minutes. The production deploy runs the same check once as its smoke (until launch it checks the maintenance page instead).

- **Results:** `journalctl -u moz-synthetic@production -n 50` (one line per page: path, verdict, status, ms); System page → "Synthetic checks".
- **Its settings:** `/etc/moz/<env>/env/synthetic.env`, which `write-env <env> worker` makes from the worker's settings without the push, storage, Google and usage keys. If it is missing or older than `worker.env`, the run uses `worker.env`.
- **On / off:** a run does nothing until the worker env has `SYNTHETIC_ENABLED=true` (`infra/deploy/<env>.env`, then a deploy). Production: turn it on at launch, in the same change that sets `MAINTENANCE=off`; the timer also skips while the maintenance page is on, and while another `moz-deploy` runs (a release, a backup).
- **A failure:** read the journal line. `status 307 to /sign-in` on Wallet = the session wasn't accepted (auth or cookie change); `served from Cloudflare's cache` = a cache rule now caches HTML (fix the rule, never the check); `request failed (TimeoutError)` = the site or Cloudflare is slow or down (check UptimeRobot); `session refused: …` = the test account was changed (blocked, or something attached past the seal): find out how before anything else (audit log). Cloudflare challenging the checks (403 on every page): decide with the human; never add a bypass header or rule for them.
- **By hand:** `sudo moz-deploy synthetic staging` (prints the same lines; like the timer, it skips while `SYNTHETIC_ENABLED` isn't `true` in the worker env; only the CI deploy smoke runs regardless).
- **Staging login rotation:** the checks use their own basic-auth user `synthetic`, generated on the host. To rotate: `sudo rm /etc/moz/staging/secrets/synthetic-auth /etc/moz/staging/secrets/synthetic-auth.hash`, then redeploy staging (the deploy's `write-env staging caddy` makes a new pair and Caddy restarts with it).
- **Never** give the test account a password, passkey, Google sign-in, membership, staff or admin role: the database refuses it (0144), and the check refuses to run if it ever happens.

## 53. Host reboot window: 04:30 UK (T-4)

**Alert:** none (a planned nightly window; one `health.synthetic` or UptimeRobot "down" between 04:30 and 04:45 is expected).
**Owner:** developers.

The human chose to keep the automatic reboot (16 Dec 2026, DECISIONS "P5-12 start"). `unattended-upgrades` installs security updates once a day (Ubuntu's `apt-daily-upgrade.timer`; Ubuntu and Docker's repository, `infra/host/files/apt/52moz-unattended-upgrades`) and, **only when an update needs it** (a kernel or libc update writes `/var/run/reboot-required`), schedules a reboot for the next **04:30** host time (Europe/London). Production and staging are down together for the reboot, usually 1–3 minutes.

- **What comes back by itself:** every container (`restart: unless-stopped`), the Tunnel (`cloudflared` reconnects), the origin firewall (applied as Docker starts, `docker-moz-origin.conf`), and every Persistent timer that missed a run while the host was down (backups, the weekly base backup, the seed reset, the load-test prune). The synthetic timer isn't Persistent: its next run is at most 10 minutes away.
- **What to expect in the mail:** often nothing. Sometimes one synthetic-check failure or one UptimeRobot "down" between 04:30 and 04:45 while the containers start. Check with `last reboot | head -3` and `journalctl -b -1 -u unattended-upgrades | tail` (the update that asked for it). A failure that is still there at 04:50 is a real fault: follow its section (§1, §13, §52).
- **What a reboot can cut:** the Sunday base backup (starts 03:30) when it runs long, and Monday's staging seed reset (04:30, same minute): see §56. The nightly dump (02:30) is normally done by then.
- **Hold the reboot for a night** (a demo, a launch, a migration being watched): `sudo shutdown --show` says whether one is scheduled; `sudo shutdown -c` cancels it and `sudo systemctl stop apt-daily-upgrade.timer` stops new updates; `sudo systemctl start apt-daily-upgrade.timer` the next day (the next update run schedules the reboot again). Note it in SESSION_LOG. Reboot by hand at a quiet time with `sudo systemctl reboot` if `/var/run/reboot-required` has been there for more than 3 days (harden.sh prints it too).
- **Change the time:** edit `Automatic-Reboot-Time` in `infra/host/files/apt/52moz-unattended-upgrades`, keep it outside 02:15–04:15 (dump, base backup) and away from 04:30 Monday if the seed reset moves, re-run `harden.sh` (it checks the value is loaded); DECISIONS line.

## 54. Tunnel cut-over: staging and production behind Cloudflare Tunnel (T-5, C-44)

**Alert:** none (a planned change, T-5).
**Owner:** developers.

Staging moves from the VPS's published 443 (three walls, §13) to its own Tunnel in **two releases with the hostname in between**, so it is reachable at every moment and each step has a way back (P5-12 step F, `docs/plans/p5-12-f.md`). Production has no other way in than its Tunnel. Done once, inside `pnpm parallel staging freeze`, at a quiet hour; kept for a rebuild (§14) or a tunnel that has to be re-created.

**Tunnels (H-110):** one per environment, each with its own token (GitHub secret `CLOUDFLARE_TUNNEL_TOKEN` in the environments `staging` and `production`; `moz-deploy` refuses a token of the other's tunnel). The first token pins its tunnel (`/etc/moz/<env>/tunnel-id`): compare it once, `sudo moz-deploy pin-tunnel <env>` with the dashboard's Tunnel ID → "unchanged". Another tunnel's token is refused until a developer runs that command with the new id (after re-creating a tunnel). A new token that doesn't connect is taken back with its release: the last one that did serves again, and the one in GitHub has to be corrected before the next Deploy. `moz-production` has **two** hostnames, both → `http://caddy:80`: `app.mozrewards.com` and `stats.mozrewards.com` (Umami, behind Access). `moz-staging` has one, `staging.mozrewards.com` → `http://caddy:80`, **added only at step 4**. Catch-all 404 on both.

**Before:** write down the current staging release and Deploy run, the DNS record as it is (`staging` = proxied A → the VPS IPv4), and the undo of each step below.

1. **Token:** staging's `CLOUDFLARE_TUNNEL_TOKEN` is set (where: §58). Without it a Deploy stops at "env files" with nothing written and staging keeps running its release.
2. **Host scripts first:** `harden.sh` from the new checkout (an older `moz-deploy` refuses the new role, so the Deploy would stop there, staging untouched). `sudo moz-origin-firewall mode` → `open`. *Undo:* `sudo moz-origin-firewall open`, **then** `harden.sh` from the old checkout (the old firewall script doesn't know the closed mode's two extra rules and would leave them).
3. **Release 1, the Tunnel beside 443. Deploy it twice** (two commits), so that the current *and* the previous release have the Tunnel: from here on a rollback to a release without one would cut staging off. The release passes only with a connected Tunnel. *Undo:* roll back (§5).
4. **The hostname (human).** Only once a Deploy's smoke says "http is redirected to https" (not its warning): through the Tunnel, Caddy takes plain http for https. From here until step 6, deploy no commit from before the Tunnel (it would remove the Tunnel's container and staging with it): the freeze stays on until `close`. Cloudflare → DNS → edit the `staging` record **in place** from A to CNAME, target `<moz-staging's tunnel id>.cfargotunnel.com`, proxied; and the hostname on the tunnel. Never delete it first and add it again: in between, resolvers cache "no such name". 443 still answers, so *undo:* edit the same record back to the proxied A record. (31 Dec 2026: the dashboard says that a type change "replaces this record"; the name kept resolving in our check after it. Between the record and the route staging answers 503, so have the route's form ready: Networking → Tunnels → `moz-staging` → Routes → Add route → Published application.)
5. **Check, still open:** `https://staging.mozrewards.com/api/health/ready` → 200, one `sudo moz-deploy synthetic staging` (§52), the live checks of the plan. `http://staging…` answers with a redirect to https ("Always Use HTTPS"). A 200 alone may still have come through 443, and `close` would then cut everyone off, so prove the way: the DNS record is the CNAME, and a request for a made-up path (`/path-check-<random>`, a 404; the log drops query strings) leaves its line under the Tunnel listener's logger in Caddy's access log, none under 443's.
6. **Close the origin:** `sudo moz-origin-firewall close` (refused while the Tunnel isn't connected; it can't see whether the hostname uses it, step 5 does), `sudo moz-origin-firewall check` → `ok (closed: …)`, and staging still answers. The mode is the host's: it survives restarts, the daily refresh and `harden.sh`; no file means open, an unreadable one closed. *Undo:* `sudo moz-origin-firewall open`.
7. **Release 2 drops 443.** `moz-deploy` takes it only with the firewall closed and the Tunnel connected. *Undo:* roll back to release 1 (443 published but dropped; the Tunnel serves).
8. **Proof that the origin is closed.** From a laptop `curl -m 10 https://<VPS IP>` and `http://<VPS IP>` time out (exit 28), but they did before too (only Cloudflare got through), so that alone shows nothing. The evidence is all four: `sudo docker ps --format '{{.Names}} {{.Ports}}'` shows no published port, `sudo ss -Htln 'sport = :443'` is empty, the firewall's `check` says closed, and the outside probe.
9. **Cache:** `curl -sI` on `/`, `/sign-in`, `/wallet` shows `cf-cache-status` absent or `DYNAMIC`/`BYPASS`, **never `HIT`** on HTML (nonce CSP, §10); static files and `cdn.` may be HIT.
10. **Afterwards, retire the origin certificate** (`wip/P5-12-r3`: the `origin-tls` role, its two secrets in `deploy.yml`, the mount, the origin-pull CA in Caddy's image, the expiry reading and its alert). Production never had one.
    1. Land it only when the release before it publishes no 443 either, so after the first Deploy that follows release 2: `sudo cat /var/lib/moz/staging/release-current /var/lib/moz/staging/release-previous`, both from `0fe0c59a0` or later. It changes nothing in `infra/host`, so **no `harden.sh`, before or after**; the installed `moz-deploy` works with the old files there and without them. Caddy's image has a new name on both environments: a few seconds' restart.
    2. After that Deploy, and once `release-previous` is still without 443, delete: on the host `/etc/moz/staging/caddy-tls/origin.crt` and `origin.key` (keep the empty folder: release 2 and the one after it still mount it on a rollback); the GitHub secrets `CLOUDFLARE_ORIGIN_CERT_STAGING` and `CLOUDFLARE_ORIGIN_KEY_STAGING` (**never earlier**: the Deploy before this one fails without them); at Cloudflare the staging origin certificate (SSL/TLS → Origin Server, revoke) and Authenticated Origin Pulls (off; harmless while on). From then on a release that publishes 443 is refused ("no origin certificate"). Revoke at Cloudflare last, it can't be undone. Once the two secrets are gone, never revert this change and never re-run an old Deploy run: both stop at "env files" (the running release keeps serving). Deploying an older commit by hand uses main's workflow and is fine.
    3. Close T-5 and C-44 with the evidence of steps 5, 8 and 9.

**A Deploy that is red only at "plain http is redirected to https"** means "Always Use HTTPS" is off at Cloudflare (SSL/TLS → Edge Certificates). The release itself is fine and a rollback doesn't help: switch it on and re-run.

**Production** doesn't wait for any of this: maintenance page through its Tunnel (503 + `Retry-After`), `moz-production` Healthy, no published port, cache check.

**If staging stops answering:** after step 4, edit the DNS record back to the proxied A record; after step 6, first `sudo moz-origin-firewall open`; after step 7, first roll back to release 1. In that order from the latest step backwards. **Once step 10.2 is done none of this applies:** no release with 443 can come back, and an A record would point at a host with nothing on 443; leave DNS alone and repair the Tunnel (§13). **Worked when:** steps 5, 8 and 9 pass and UptimeRobot is green.

## 55. A deploy while a backup runs (and the other way round)

**Alert:** none of its own (the Deploy run fails with `another moz-deploy is still running`; a dump held up too long shows as `health.backup`).
**Owner:** developers.

`moz-deploy` and `moz-backup` share one lock (`/run/lock/moz-deploy.lock`), so a release's migrations never run while a dump or base backup is being taken.
- **Deploy during a dump:** the deploy waits up to **15 minutes** for the lock, then fails with `another moz-deploy is still running`. Nothing was changed (the lock is taken before any step). Re-run the Deploy workflow once the backup has finished (`journalctl -u moz-backup@<env> -f`, or `-u moz-basebackup@<env>` on Sunday). A nightly dump takes minutes; a long wait points at a stuck upload (§1 health.backup).
- **Backup during a deploy:** the backup waits up to **1 hour**, then fails and writes `backup:dump-failed` (health.backup mails at once). Run it by hand after the deploy: `sudo moz-backup run <env>` (or `base <env>`).
- **Synthetic checks** never wait: a run that finds the lock taken skips (§52). **WAL archiving** is not behind the lock and goes on during both.
- **Worked when:** the deploy's smoke is green and the backup's heartbeat is fresh (System page "Backups").

## 56. Host reboot in the middle of a backup

**Alert:** `health.backup` (§1).
**Owner:** developers.

A reboot (the 04:30 window §53, a hand reboot, or Hostinger maintenance) kills a running `moz-backup`.
- **What is left behind:** no partial backup. Each object is one single-part upload that either exists whole or not at all, and a dump is only counted when the stored size and ETag were checked. The work folder (`/var/lib/moz/<env>/backup-work`, ciphertext only) is emptied at the end of the next run. Usually **no heartbeat** is written for the killed run: neither `dump` nor `dump-failed`.
- **What alerts:** health.backup when the last good dump is older than **26 hours**, or the last base backup older than **8 days**. A killed base backup is not re-run at boot (the timer already counts it as run), so nothing alerts for up to a week.
- **Do, after any reboot between 02:30 and 05:00:** `journalctl -b -1 -u moz-backup@production -u moz-basebackup@production | tail` (and staging). A run with no "dumps uploaded and checked" (or "base backup") line was cut: run it again by hand, `sudo moz-backup run <env>` / `sudo moz-backup base <env>`. A cut Monday seed reset: `sudo moz-deploy seed-reset staging`.
- **WAL:** Postgres retries an interrupted `wal-push` after it starts again, so the archive has no gap; health.backup alerts if no WAL segment has arrived for 10 minutes.
- **Worked when:** System page "Backups" shows a dump from today and a base backup from the last 7 days.

## 57. Incident process: triage, contain, rotate, tell the client, ICO within 72 hours

**Alert:** any (§1), an UptimeRobot monitor, a Sentry spike, a report from a shop, a customer or the security.txt mailbox (`SECURITY_CONTACT`), or a provider's notice.
**Owner:** developers (the first of us to see it leads until the other takes over, said out loud in our chat); the client decides on, and makes, any report to the ICO and to the people affected.

*(P5-13, C-230; SECURITY §12, COMPLIANCE §2.1)* The one place for how we run an incident. The topic procedures (§9 key leak, §14 VPS rebuild, §42 illegal content, §43 fraud, §44 game exploit, §48 break-glass…) are the **contain** step inside this one. Support is best effort in business hours by the two developers, uptime alerts on both phones, no 24/7 rota; an alert out of hours is picked up when one of us sees it (post-launch support is a separate agreement with the client, H-24).

1. **Open a record** (2 minutes), **privately**: a note in the password manager (or the developers' own chat) headed `INCIDENT <yyyy-mm-dd hh:mm UK>`: what was seen, by whom, when. Every later step adds a timed line. **Not in the repo while it is open:** the repository is public, so "a secret leaked, not yet rotated" must never be pushed. Even the private record holds no personal data or secret: ids, counts and hashes only. Once contained, a short summary goes into `progress/SESSION_LOG.md`.
2. **Triage: pick a severity.**
   | Severity | Means | Pace |
   |---|---|---|
   | **SEV1** | Personal data exposed or possibly exposed; a secret leaked; an admin account misused (`auth.break_glass_sign_in` nobody expected, `audit.integrity`, `broadcast.scheduled` nobody sent); production down for everyone | Drop everything; both of us; the client told the same day |
   | **SEV2** | A core flow broken for many (scan → join → earn → redeem, sign-in, shop dashboard); data wrong but not exposed (`integrity.issue` on real rows); backups failing (`health.backup`) | Same working day |
   | **SEV3** | A page or minor feature broken, a workaround exists; a quota near its limit | Next working day, or the next task |
3. **Contain** (stop the harm before finding the cause): roll back a bad release (§5); rotate a leaked secret (§9, §58); block an account or suspend a shop (Admin → Customers / Shops, ADMIN_GUIDE); switch a feature off with its kill switch (marketplace §45, review help §36, service worker §19, broadcasts' emergency stop §39); take content down (§42). Keep what you need for later: don't delete logs, audit rows or the offending rows (the audit log is write-once anyway, §47).
4. **Rotate secrets** that could have been seen, even when unsure (rotation is cheap, a missed key is not): §58, which says what each rotation breaks.
5. **Tell the client** (the platform's operator and the data controller for platform accounts): SEV1 the same day, SEV2 within a working day, by email, with what happened, what is affected (counts, not names), what we did, what happens next. Each **shop** is an independent controller for its member data (COMPLIANCE §2.1): when a shop's member data is involved, the client tells that shop without undue delay, and **within 24 hours** (Shop Terms, data-sharing duties).
6. **Personal data breach: the ICO within 72 hours.** Any breach of security leading to the accidental or unlawful destruction, loss, alteration, unauthorised disclosure of, or access to personal data. The **72 hours** run from when the controller becomes aware, so we tell the client at once (step 5), not after the investigation. The client decides, with our facts, whether it is reportable (likely to result in a risk to people's rights and freedoms); if yes, the client reports it to the ICO within 72 hours (online form or helpline), even if some facts are still to come; if the risk to people is **high**, the people affected are told without undue delay (in-app notice and email; wording from the client). We supply: what data and how many people (from the audit log and the database, as counts), when it started and ended, the cause as far as known, what we did, and what we'll do so it doesn't happen again. **Every breach is recorded**, reported or not (what, effects, what we did, why not reported): in the client's breach log (private), and once contained a summary without personal data in DECISIONS.
   **People or shops outside the UK (IC-4; checked 29 Dec 2026, not legal advice).** On top of the ICO, also when only some of the people affected are there. The client sends these reports too, with our facts, so the client is told **at once**, not just the same day. The contact named in them is the one on the Privacy Policy.
   | Country | Report to | By when | What it holds | Source |
   |---|---|---|---|---|
   | **India** | CERT-In: incident@cert-in.org.in, phone 1800-11-4949, form `cert-in.org.in/PDF/certinirform.pdf` | **6 hours** after noticing it or being told. Data breaches and leaks, intrusion, denial of service and other severe incidents. What isn't known yet follows later | What happened, when, the systems affected, what we did, a contact; CERT-In can ask for the logs (180 days, §15) | CERT-In Directions No. 20(3)/2022 of 28 Apr 2022, points (ii) and (iv), Annexure I; CERT-In's FAQ of May 2022, Q26, Q30, Q35 (both read on cert-in.org.in) |
   | **Saudi Arabia** | SDAIA, through its National Data Governance Platform (dgp.sdaia.gov.sa). The service asks for a registration, which we don't have (adviser's question 2): the client asks the adviser the same day | **72 hours** after becoming aware, when the breach may harm the data or the people. The people affected: without undue delay | What happened, which data and how many people, the risks, what was done, whether the people were told, a contact; later facts with the reason for the delay | SDAIA's English Implementing Regulation of the PDPL, Art. 24, and its Breach Incidents Procedural Guide (Oct 2024). **Seen only as search extracts of SDAIA's own pages; the site doesn't answer from here, so the final text is not checked word for word.** A draft of 6 Oct 2026 would drop the "may harm" condition; not found adopted |
   | **Pakistan** | Nobody | No duty found for a company like ours. No general data protection law in force; the reporting times found are for telecom licensees and bodies with their own CERT | — | Searches on pkcert.gov.pk, pta.gov.pk and in the press; not confirmed by an adviser |

   India adds a second report, to the Data Protection Board, when the main duties of its data protection act start on 13 May 2027: look it up before then.
7. **Recover and verify:** the fix (test first, CLAUDE.md §1), deployed (§4); the "worked when" of the procedure used; reconciliation clean (§20); Sentry quiet; for a rotation, the old value refused.
8. **Close:** a short review within a week in SESSION_LOG (timeline, cause, what went well, what to change), every action as a task or a FOLLOWUPS line, a KNOWN_ISSUES entry if it can happen again, and this RUNBOOK changed where a step was missing.
- **Worked when:** the harm has stopped, secrets that could have been seen are rotated, the client has been told (and the ICO, when the client judged it reportable, inside 72 hours; CERT-In inside 6 and SDAIA inside 72 when India or Saudi Arabia is touched), and the record is closed with its actions.

## 58. Rotate secrets and keys (planned or after a leak)

**Alert:** none (planned: when a developer leaves, a laptop is lost, a provider asks, or yearly; unplanned: §9 and §57).
**Owner:** developers (a provider-held key needs that account's holder; the human enters the new value into GitHub secrets and the password manager, Claude never sees it).

*(P5-13; SECURITY §7 secret inventory)* Every staging and production secret has its own value per environment. **Where** is the table below. The general steps for a **generated** secret (`AUTH_SECRET`, `DATA_ENCRYPTION_KEY` via §18 only, `BLIND_INDEX_KEY` via §62, `MEMBER_QR_SIGNING_KEY`, `HEALTH_TOKEN`, `DB_OWNER_PASSWORD`): delete it (every place the table names), then `node scripts/deploy-secrets.mjs <env>` (it finds the right place by itself, makes only the missing secrets, in the right format, never prints them, and writes a one-time 0600 file for the password manager, H-41), then deploy that environment (§4; the deploy job rewrites the host env files). A **provider** key: make the new one in the provider's console, set the GitHub secret, deploy, then revoke the old one. A **host-made** secret (database and Redis passwords, Postgres superuser): see its row; these steps run inside the staging freeze (no Deploy running), with the undo written down first. One secret at a time, one environment at a time (staging first when both need it, at a quiet hour: staging is a live service).

**Where a secret is set or deleted** (§67 moves them; `gh secret list --env <env>` shows whether the copy has run). Since §67 step 6 the deploy reads the environment's value only: a change in the old place alone does nothing. The old place counts only if step 6 is undone:

| When | Set | Delete |
|---|---|---|
| Before §67 step 4 (`--env <env>` lists nothing, or there is no such environment) | `gh secret set <KEY>_<ENV>` | `gh secret delete <KEY>_<ENV>` |
| From step 4 to step 7 (both lists hold it): **in both places.** Only what can't wait, such as a leak | both commands, the same value | both commands |
| After step 7 (`gh secret list` is empty) | `gh secret set <KEY> --env <env>` | `gh secret delete <KEY> --env <env>` |

`DEPLOY_SSH_KEY` has no ending anywhere: one repository-wide, later one in each environment. A **generated** secret replaced in the middle row: the script fills the environment only; put the same value from its file into the old place too, else §67 step 4 can't be run again and step 6 can't be undone for it.

| Secret | Rotate how | What breaks |
|---|---|---|
| `AUTH_SECRET` | General steps | Everyone is signed out (customers, staff, admins) |
| `DATA_ENCRYPTION_KEY` | **Never in place:** §18 (new key, old key kept decrypt-only in `DATA_ENCRYPTION_OLD_KEYS`, `pnpm keys:reencrypt`) | Nothing, if §18 is followed; the old key stays in the password manager until the last backup sealed with it has expired |
| `BLIND_INDEX_KEY` | §62: the general steps, then `keys:rehash`. **Production only:** staging can't be rotated yet (its demo accounts, FOLLOWUPS P5-14) | Until `keys:rehash` ends, a search by phone (shop, admin, account recovery) misses customers; joining, earning and redeeming go on (nothing relies on a phone being unique). For good: codes open at the deploy, unsubscribe links in older weekly emails, matching of IP hashes and device signals from before and after (the table in §62). After a leak, values made with the old key stay in logs, audit rows and backups: do the §57 step 6 assessment too |
| `MEMBER_QR_SIGNING_KEY` | General steps | Saved and printed member QR codes (and offline cards) stop working; the app fetches a new one once it is online |
| `DB_OWNER_PASSWORD` (migration owner) | General steps (hex, 24–128 characters) | Nothing; the next deploy sets it |
| Database passwords (`moz_app`, `moz_auth`, `moz_worker`, Umami) and Redis passwords | Host-made by `moz-deploy init-env` (no GitHub secret): inside the freeze, `sudo rm /etc/moz/<env>/secrets/<db-app\|db-auth\|db-worker\|redis-queue-web\|redis-queue-worker\|redis-cache-web\|redis-cache-worker>`, `sudo moz-deploy init-env <env>` (new passwords and Redis ACLs), restart `redis-queue`/`redis-cache`, then deploy (the bootstrap sets the role passwords, write-env rewrites the URLs) | Jobs and requests fail between the Redis restart and the deploy: do both back to back |
| Postgres superuser password | Host file `/etc/moz/<env>/postgres/superuser-password` (made by `init-env` when missing); change it with `ALTER ROLE postgres PASSWORD …` inside the container and in the file together | Nothing, if both change together |
| `EMAIL_API_KEY` / `EMAIL_FALLBACK_API_KEY` | New sending-only key in Resend / Brevo, GitHub secret, deploy, then delete the old key | Nothing (the other provider covers the gap) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` (public uploads), `S3_PRIVATE_ACCESS_KEY_ID` / `S3_PRIVATE_SECRET_ACCESS_KEY` (receipts, exports), the backup bucket's token, the audit bucket's token | A new bucket-scoped R2 token, GitHub secret, deploy, then revoke the old token | Uploads (or backups / the audit export) fail between revoke and deploy: deploy first |
| `GOOGLE_CLIENT_SECRET` | Google Cloud console, the environment's own OAuth client | "Continue with Google" until deployed |
| `TURNSTILE_SECRET_KEY` | Cloudflare dashboard | Turnstile-protected forms until deployed |
| `SENTRY_DSN` | Sentry project settings (new key, then disable the old) | Nothing (low sensitivity) |
| `HEALTH_TOKEN` | General steps (base64url) | Only the per-check detail of `/api/health/ready` (anyone reading it with the old token) |
| `CLOUDFLARE_ANALYTICS_TOKEN`, `UPTIMEROBOT_READONLY_KEY` (provider-usage readers) | Provider console (read-only scope), GitHub secret, deploy | The `quota.r2_*` / `quota.uptime_monitors` readings until deployed |
| `ACCESS_ALLOWLIST` (production; addresses, not a key) | §65 | Nothing; a leak is personal data (§57) |
| `REVIEW_CODE_SHA256` (hash of the Play reviewers' code) | §66 "Rotate the code" | The old code; a session made with it lives up to 2 h unless the switch goes off first |
| `UMAMI_APP_SECRET` (production) | General steps | Umami dashboard sessions |
| `BASIC_AUTH_PASSWORD` (staging) | General steps (H-53); tell whoever uses the staging login, and update the developers' local copies (CLAUDE.md §3) | The staging login, for anyone with the old one |
| VAPID key pair | §24 | Every device re-subscribes to push |
| Cloudflare Tunnel token | §13 (new token, GitHub secret, deploy) | The site until `cloudflared` reconnects |
| Synthetic checks' staging login | §52 "Staging login rotation" | Nothing |
| Break-glass account | §48 | Nothing |
| Backup OpenPGP key pair | A new pair (H-26 steps), the new public key into the backup config, a deploy; keep the **old private key** in the password manager until every backup sealed with it has expired (35 days) | Nothing; a restore of an older backup needs the old private key |
| `DEPLOY_SSH_KEY` | Never add a line to `authorized_keys` by hand (it would give CI an unrestricted shell). Replace `infra/host/files/deploy_ci.pub` (commit), re-run `harden.sh` inside the freeze (it writes the restricted `command="sudo -n moz-deploy"` line), update the `DEPLOY_SSH_KEY` secret (every place it is in), then a staging deploy to check | Deploys between the harden run and the secret update |
| A developer's SSH key | Replace their `.pub` in `infra/host/files/admins/` (commit), re-run `harden.sh` inside the freeze | That developer's SSH access until done |

- **Worked when:** the old value is refused (provider console, or a sign-in with an old session), the new deploy is healthy (§4 checks), and the password manager holds only the new value (plus any old key a rule above keeps).

## 59. Error-budget policy

**Alert:** none of its own (UptimeRobot's monthly uptime figure and the SLO figures from the logs; reviewed monthly and at every sub-phase close).
**Owner:** developers.

*(P5-13; ARCHITECTURE §11)* Internal targets, never a client SLA: availability 99.5% a month (about **3 h 36 min** of downtime in a 30-day month), approve → credited p95 < 2 s, SSE delivery p95 < 3 s, sign-in email sent p95 < 30 s.
1. **Monthly** (first working day) and at every sub-phase close: read UptimeRobot's uptime for `/api/health/ready` and `/api/health/worker`; the three p95 figures come from the request and job logs as ARCHITECTURE §11 "How each is measured" says (approval → ledger write → SSE send timestamps; the sign-in outbox row's `created_at` to its job's completion). The System page's per-route p95 latency is a hint, not the SLO figure. Write the four figures in SESSION_LOG.
2. **Budget spent** (an SLO missed in the month): the next task is the reliability fix for its cause, recorded in PROGRESS; feature work continues once that fix ships. A planned maintenance window the client was told about in advance doesn't count.
3. **Budget half spent** before the 15th: no risky change (infrastructure, a migration that isn't plain expand) until the cause is understood.
- **Worked when:** the month's figures are recorded, and a missed SLO has its fix task in PROGRESS.

## 60. Data protection complaints

**Alert:** `complaint.received` (one per complaint), `complaint.ack_due` (daily, 7 days or less before the 30-day acknowledgement date).
**Owner:** platform team (admin owner and support); developers only when the page or its job fails.

*(P5-01; COMPLIANCE §2.5, Data (Use and Access) Act 2025)* A customer complains about how their data was handled from the app (Me → Privacy and data → Make a complaint about my data). The acknowledgement is due **30 days** after the complaint; a decision follows without undue delay; records are kept 3 years after closing.
1. **Same working day:** Admin → Customers → Data requests (`/admin/customers/requests`) lists open and acknowledged complaints, earliest due first; open the complaint (`/admin/customers/complaints/<id>`). Reading it is audited.
2. **Acknowledge in writing** outside the app (email to the customer's sign-in address), then mark it **Acknowledged** on the page. Closing an open complaint acknowledges it too.
3. Investigate; if it shows a breach, §57. Answer the customer (what we found, what we did, and that they may complain to the ICO), then mark it **Closed**. A person in India gets this answer within one month of complaining.
4. Never copy the complaint text into a ticket, chat or SESSION_LOG: it stays in the detail view.
- **Worked when:** the complaint is Acknowledged before its due date, and Closed with the answer sent; no `complaint.ack_due` for it.

## 61. Common failures: symptom → where to go

**Alert:** various (the symptom column).
**Owner:** developers.

*(P5-13)* A quick index for the failures we have met; each line points at the procedure.

| Symptom | Likely cause | Go to |
|---|---|---|
| Site down from outside, containers healthy | Tunnel / Cloudflare / origin lock | §13 |
| Every page 502/503 after a deploy | A replica failed its health check (the deploy should have put the old one back) | §4, §5 |
| A deploy run is refused at `resolve` | The SHA isn't on main, or has no green CI run for its push to main yet | §4 "Refusals" |
| A deploy stops at migrations | An old row breaks a `VALIDATE CONSTRAINT`; a missing role | §4 (the count query) |
| Sign-in links don't arrive | Both email providers failing, or the budget | §10, §35 |
| Points approved but not shown on the phone | SSE down or a reconnect storm; the worker/outbox stuck | §22, §8, §21 |
| Jobs not running, `health.scheduler` | Worker down or redis-queue down | §8, §7 |
| Rate-limited actions answer 503 | redis-queue down or full (fail closed) | §7 |
| Photos don't appear after upload | The upload pipeline (worker, R2) | §27 |
| Receipt PDF missing | A stuck outbox row or PDF job | §21 |
| Push notifications stop for everyone | VAPID keys wrong or rotated | §24, §33 |
| An installed app shows an old version | The service worker | §19 |
| `/s/<code>` says the shop doesn't exist | Code typed wrong, shop closed or suspended | §17 |
| The ledger and a balance disagree | Reconciliation | §20 |
| Searching by phone finds nobody, or misses some customers | A new `BLIND_INDEX_KEY`, or a restore from before one, without `keys:rehash` | §62 |
| Disk alert | Images, WAL, logs | §12 |
| Backups alert after a reboot | A cut backup run | §56 |
| A shop can't activate or didn't get its invoice | Activation / invoices | §25, §26 |
| A customer asks for their data or deletion | DSAR / erasure | §28 |
| A shop owner or staff member lost their phone and their backup codes | They can't sign in without a reset | §63 |
| A shop owner, staff member or admin forgot their password | They need a password link | §64 |
| Password links don't arrive | No confirmed two-step, a two-step reset in the last 3 days, an admin's address, a limit, or the mail | §64, §10 |
- **Worked when:** the symptom is gone and the procedure's own "worked when" holds.

## 62. Rotate the lookup key (`BLIND_INDEX_KEY`)

**Alert:** none (a planned rotation, or step 1 of §9 after a leak).
**Owner:** developers.

*(P5-14)* Customers are found by phone through a keyed hash of the number (`customer_profiles.phone_hash`), made with a key derived from `BLIND_INDEX_KEY`. There is one key at a time: after a new one, `keys:rehash` opens every sealed phone (`DATA_ENCRYPTION_KEY`) and makes its hash again. **Production only for now:** staging's demo accounts are made from this key and keep their old sign-in details, so a staging rotation fails the deploy's demo sign-in check (FOLLOWUPS P5-14). The commands below name production on purpose.

**If staging's key has leaked** and that step isn't built yet: ask the human first (shop owners use staging), suspend the demo staff and admin accounts and end their sessions, then follow the steps with `staging` / `_STAGING`. Expect the deploy to be red at its demo sign-in check only; any other red step is a real failure. The demo accounts stay suspended until they have new sign-in details.

What else is made with the key (`--dry-run` prints this list):

| Made with it | After the rotation |
|---|---|
| Phone lookup values | Re-hashed by step 5. Between the deploy and its end, shop customer search, admin search and opening an account recovery miss the customers not done yet; joining, earning and redeeming go on |
| Sign-in limits, lockouts and waits by email address; an admin invite in progress | Start again; the invite repeats its two-step |
| Account recoveries in progress | Left as they are and only counted; approval and completion check the address again |
| Reward and offer codes open at the deploy (15 minutes) | Stop working; a till that types one gets a wrong code, and the customer makes a new one |
| Unsubscribe links in weekly emails already sent | "This link no longer works", for up to 60 days; the next weekly email has a working one |
| IP hashes in the audit log and its export | Never rewritten; values from before and after don't match |
| Device signals (fraud) | Can't be made again; the old ones expire after 90 days, the shared-device checks start again, and one device may be flagged twice that month |
| Staging only: demo accounts, the moved-people list | Demo accounts: see above. The list no longer opens: never rotate between `moz-shop-move export` and `forget` (check `sudo moz-shop-move status`) |

1. **Before:** the password manager holds the **current** key (it is the only way back; GitHub never shows a secret again). Pick a quiet hour, start no other release until step 6 is done, and don't rotate `DATA_ENCRYPTION_KEY` at the same time.
2. **Dry run** (worker container). It opens every phone and changes nothing:
   ```
   sudo docker exec moz-production-worker-1 node cli/keys-rehash.mjs --dry-run
   ```
   It must exit 0 with `0 of <n> phone(s) are hashed with another key`. Note the **lookup key id** it prints. `STOPPED … does not open` names a damaged row: restore that value first (§6), never delete it. After a leak, the human decides whether to rotate before that repair: the run in step 5 then stops at that row, and customers after it can't be found by phone until it is repaired. `STOPPED … not in the keyring`: §18 step 4.
3. **New key and deploy:** the general steps of §58 (`gh secret delete BLIND_INDEX_KEY_PRODUCTION`; after §67 step 7 `gh secret delete BLIND_INDEX_KEY --env production`; in between both, see §58 "Where"; then `node scripts/deploy-secrets.mjs production`, the new key into the password manager next to the old one, then deploy, §4). **Deploy red?** Don't touch the secret again: the containers may be on different keys. Fix the cause and deploy again until it is green, then go on.
4. **All three containers are new:** `sudo docker ps --filter name=moz-production- --format '{{.Names}} {{.Status}}'` shows web-1, web-2 and worker-1 started by this deploy. A container left on the old key goes on writing old values.
5. **Re-hash.** First the dry run, to compare the key id before anything is written:
   ```
   sudo docker exec moz-production-worker-1 node cli/keys-rehash.mjs --dry-run   # the lookup key id must DIFFER from step 2's
   sudo docker exec moz-production-worker-1 node cli/keys-rehash.mjs             # batches of 500, one audit row each
   sudo docker exec moz-production-worker-1 node cli/keys-rehash.mjs --dry-run   # expect: 0 of <n> phone(s)
   ```
   **Same id as in step 2?** The worker still has the old key: don't run the second command and don't touch the secret again; deploy again until it is green, then steps 4 and 5. For the dry runs read the count, not the exit code: they exit 0 with phones still to do. Interrupted? Run it again: at most one batch was rolled back. `FAIL … still hashed with another key` = a process still writes with the old key: deploy again, run again.
6. **Worked when:** the last line of the run is `keys:rehash: PASS, every phone is on lookup key id "<new id>"`, the dry run after it counts 0, and searching a known customer's phone in the admin finds them. Copy the lines into SESSION_LOG and write the id next to the key in the password manager.
- **Way back (planned rotation only):** put the **old key** back into the GitHub secret (where: §58), deploy, run step 5 again: every value returns to what it was. `action=rollback` (§5) changes the image, not the key, so it is not the way back. **After a leak never go back to the old key:** fix forward, with another new key if needed.
- **Keep the old key** in the password manager until step 6 has held for a few days, then delete it (after a leak: mark the entry "leaked, never use again" at once). Backups don't need it: after restoring one from before the rotation, run step 5 (§6 step 3).
- **After a leak:** values already made with the old key stay in logs, audit rows and backups, and rotating doesn't change them. Do the personal-data assessment of §57 step 6 as well.
- A new `*_hash` or `*_key` column must be listed in `HASH_COLUMNS` (src/server/jobs/rehash.ts), and a new purpose of the key in `ROTATION` (src/server/security/key-rotation.ts); the command refuses to run otherwise, and the tests fail.

## 63. Reset a shop owner's or staff member's two-step

**Alert:** none when someone asks (they lost their phone, passkeys and backup codes); `auth.staff_second_factor_reset` reaches both developers after every reset.
**Owner:** the client's admin owners (steps 1 to 4); developers for a rollback and the two log lines at the end.

*(P5-14)* Only an admin **owner** can do this, on `/admin/shops` → the shop → **Team**. Support doesn't see the button. For the admin team use `/admin/team` instead. Still have one backup code? Then no reset is needed: **Use a backup code** on the sign-in page.

**Ask first: "Do you know your password?"** Ask an admin too, before a reset on `/admin/team`. If they don't, **the password comes first** (§64), and the two-step reset 3 days (72 h) after they have changed it. The other way round, no password link goes out for 3 days after a two-step reset, and they need the password to set two-step up again: they are locked out until those 3 days are over (a shop member), or for good (an admin: §64).

1. **Check who they are first. Never act on the call or email that asks.** Never ask for a password or a code.
   1. Is the number in the shop's application the phone that was lost, or has its SIM been swapped or moved?
   2. **No:** ring back on the application's number (**Applications** → the shop), not one you are given and not only the number on the shop page. No application (a moved or demo shop)? Ring the number the client already holds.
      - A shop **owner**: ask for the owner's name, the address and the plan or last invoice.
      - A **staff member**: ring the shop's **owner** the same way and ask them to confirm the person and the loss.
   3. **Yes, or they aren't sure:** don't ring it. Check in person, or through another contact you already knew before today.
   4. No answer, a changed number or any doubt: **don't reset**. Tell the other admin owner.
2. **Tell them what happens.** They are signed out everywhere, at every shop they work at. They get an email with a link that works for 24 hours, and they need their password for it. Phone stolen? They change the password of their email account first. Password forgotten too? Stop: the password comes first (§64).
3. **Reset two-step** next to their name. Answer both questions (is that number lost; how you checked), **Continue**, then the code from your own authenticator app and **Confirm and reset**. Both answers are kept in the audit log.
   - **Never during a deploy:** wait until the run has ended (Actions → Deploy). The mails can wait until the new worker is up, and a replica of the release before may not have these rules yet.
   - **"The reset may have gone through":** look at the Team list before you try again.
   - **Refused:** the dialog says why. Also on the admin team → `/admin/team`; owns another shop → from that shop's page; more than 5 resets in an hour or 10 in a day by one admin, 3 a day for one person or 20 a day in all → wait. Password changed with an emailed link in the last 3 days → wait until 72 h after that change.
4. **They set it up:** open the link, **Sign in** with their password, connect the authenticator app, save the new backup codes, then sign in again with the password and a code.
- **Worked when:** the Team list says "Two-step was reset. The link works until …" within a few minutes, and "2FA on" with no line about a link once they have finished. Both developers have the alert; the shop's other owners and the other admin owners have a notice.
- **"Link not sent: reset again."** or **"Link expired: reset again.":** do step 3 again (step 1 only if a day has passed). If it stays "not sent", the mail isn't going out: §10, §8.
- **You didn't expect the alert:** treat the admin account it names as taken over (§57): end its sessions, reset its two-step on `/admin/team`, then reset the member again, which kills the link that was sent.
- **Rollback to a release without this (§5):** the older web code would let the password alone sign in someone who was reset and hasn't set up again. Before the rollback, see who that is, and close their links (`sudo docker exec -i moz-<env>-postgres-1 psql -U postgres -d moz -X`):
  ```
  SELECT id, shop_id, target_user_id, expires_at FROM staff_invites
   WHERE kind = 'reenrol' AND accepted_at IS NULL AND revoked_at IS NULL;
  UPDATE staff_invites SET revoked_at = now(), updated_at = now()
   WHERE kind = 'reenrol' AND accepted_at IS NULL AND revoked_at IS NULL;
  ```
  Write down the ids. Tell those people their link has stopped working, and reset them again once a release with the button is back.
- **Log line "two-step enrolment neither recorded nor taken back"** (`userId`, `inviteId`): their link closed while they were typing the code, and the database failed twice, so a new authenticator may be on that nobody checked. Find the shop (`SELECT shop_id FROM staff_invites WHERE id = '<inviteId>'`), and do steps 1 and 3 for that person again. Nothing else is needed: the reset removes it.
- **Log line "new passkey neither checked nor removed"** (`userId`, `passkeyId`): a passkey was stored but couldn't be checked against a reset, and couldn't be taken off. If that person's two-step was reset around that time, reset it again (an admin: on `/admin/team`). If not, ask them to look at **Your security** and remove a passkey they don't know.

## 64. A forgotten password (shop team or admin)

**Alert:** none when someone asks for help. `auth.password_reset` after an owner's or admin's change; `auth.password_reset_volume` and `auth.password_reset_stopped` for many requests (§1).
**Owner:** the client's admin owners (steps 1 to 4); developers for the alerts, Turnstile and the mail.

*(P5-14)* Customers have no password. A password link never skips two-step: signing in still takes a code from the authenticator app, a backup code or a passkey.

1. **A shop owner or staff member:** they do it themselves, with **Forgotten your password?** on `/staff/sign-in`. The email comes within minutes; the link works once, for 30 minutes. Using it signs them out everywhere, at every shop. An admin owner sends a link only when that doesn't work for them, for example because a limit was reached.
2. **An admin:** the public page never sends an admin a link. **Another admin owner** does: `/admin/team` → **Manage** → **Send password link**. Nobody can send themselves one. **Keep two admin owners.** With one, use the break-glass account (§48) to send it. The break-glass account's own password is changed only with its command (§48).
3. **Check who they are before you send one. Never act on the call or email that asks**, and never ask for a password or a code.
   - A shop **owner**: ring back on the number in the shop's application (**Applications** → the shop), not one you are given. A **staff member**: ring the shop's **owner** the same way. No application (a moved or demo shop)? Ring the number the client already holds.
   - An **admin**: in person, or through a number or contact you already had.
   - **Never ring a number that was lost, or whose SIM was swapped or moved.** Check in person, or through another contact you already knew before today.
   - Any doubt: don't send it. Tell the other admin owner.
4. **Send password link** next to their name (a shop member: `/admin/shops` → the shop → **Team**), choose how you checked them, **Continue**, then the code from your own authenticator app and **Confirm and send**. You never see the link. At most 5 an hour for each admin owner.
   - **Refused:** the dialog says why. Owns another shop → from that shop's page. Also on the admin team → `/admin/team`. No two-step set up → they were probably never finished: invite them again (their unfinished password is removed within an hour of the invite's end).
- **Worked when:** their row says "Password link sent. It works until …", then "Password changed with an emailed link." They have an email "Your Moz Rewards password was changed", and the shop's other owners, or the other admin owners for an admin, have a notice.
- **"Password link not sent: send it again.":** send it again. If it stays that way, the mail isn't going out: §10, §8.
- **They lost the password and two-step both:** the password first (steps 1 to 4). **Three days (72 h) after they have changed it**, reset their two-step (§63; an admin: on `/admin/team`) with a **new** identity check. There is no faster way: one mailbox must never replace both. They stay locked out for those 3 days, so a shop's other owner runs the shop meanwhile.
  - **Two-step was reset first, and now they don't know the password:** wait until 72 h after that reset. A shop member can then ask for a password link; once they have used it, reset their two-step again 72 h later. An admin can't have one without two-step: remove them on `/admin/team` and invite them at another email address.
- **"I got no email":** ask them to look in spam and to try again after 5 minutes. Then find their account on `/admin/audit` (action "Password link refused"; the reason is in the row): `no_factor` two-step was never finished; `two_step_recent` a two-step reset in the last 3 days; `admin` they are an admin (step 2); `limited` 10 links in a day, or `capped` 100 in a day for everyone (an admin owner can still send one); `unavailable` blocked, erased or being deleted. No row at all: another address, or a customer's.
- **An alert you didn't expect** (`auth.password_reset`), or someone says "that wasn't me":
  1. **Find who sent the link.** `channel: self`: someone who reads their mailbox asked for it. `channel: admin`: `sentBy` is the user id of the admin owner who sent it; look it up on `/admin/audit` ("Password link sent by an admin", the same `resetId`, with how the person was checked). Ask that admin, by phone.
  2. **That admin didn't send it:** their account is taken over. Remove them on `/admin/team` (it ends their sessions and every link they sent that isn't used yet), then §57.
  3. **The person didn't change it:** someone else reads their mailbox. The thief still can't sign in without a code, unless a phone with the mail **and** the authenticator was stolen. A staff member: the shop's owner deactivates them under **Staff** at once. An admin: remove them on `/admin/team`. A shop owner: another owner of the shop deactivates them under **Staff**; if there is none, suspend the shop (**Admin → Shops**). Leave it so until the mailbox is theirs again (new mailbox password, its own two-step on). Blocking an account (**Admin → Customers**) doesn't work for anyone on a shop's team.
  4. **Refuse every two-step reset for that person** until the mailbox is safe, whoever asks. The app refuses it for 72 h only; after that, someone with the mailbox and an admin owner who believes them could take the account over.
- **`auth.password_reset_volume` or `_stopped`:** see who asked on `/admin/audit` ("Password link asked for"). One person again and again: a nuisance, and their last mailed link keeps working. Many people: someone is trying a list of addresses; look at Turnstile's analytics and the per-IP limits (SECURITY §6). A stranger can use up the day's 100, which is accepted; admin owners can still send links, so tell them.
- **Turnstile refuses everyone on `/staff/forgot-password`** ("Please complete the security check", on staging or production, while `/join` works): the page sends no Referer, which Cloudflare's hostname check may want. Take `no-referrer` off **that page only**: its `referrer` in `src/app/(public)/staff/forgot-password/page.tsx` and its path in `src/proxy.ts` (keep `no-store` and `noindex`). **Never** off `/staff/reset-password`, whose link holds the token, and **never put Turnstile or any other third party's script on that page:** it could read the token.
- **Click tracking must stay off** at Resend (H-116): with it on, the provider rewrites the link and the token passes through its server. Brevo has no off switch, so these links never go through Brevo; while Resend fails none go out (§10).
- **Rollback to a release without this (§5):** the pages and buttons go and open links die with them; the database keeps the 72 h rules.

## 65. The lock on private production: the list, opening, rollback (P5-14, W3, T-28)

**Alert:** none.
**Owner:** developers; the list is typed by a person, never by Claude.

While `infra/deploy/production.env` says `SITE_ACCESS=private`, only a listed address can open an account or, without one, get a sign-in link. Everyone gets the same "check your inbox". Signed-out visitors see `/not-open` instead of shops, offers and the Market. Existing accounts, staff and admin invites, and the break-glass account work as usual. A missing or misspelt `SITE_ACCESS` also counts as private on production. Staging has neither setting and is open.

- **Set or change the list (H-144):** in your own terminal, the command for now (§58 "Where"), then paste **all** addresses on one line with commas between them (it replaces the old list).
  - Before §67 step 4: `gh secret set ACCESS_ALLOWLIST_PRODUCTION`
  - After §67 step 7: `gh secret set ACCESS_ALLOWLIST --env production`
  - In between: **both commands, the same line.** With only the first, the old list stays in use and somebody you removed can still get in.

  Each address exactly as it signs in: `name+test@` is not `name@`; capitals don't matter. Keep the same line in the password manager. Never put an address in the repo, a workflow, a log or a chat. Then **deploy**: the same tag again is enough (§4), the web containers restart with the new list.
- **The deploy refuses** with `production's ACCESS_ALLOWLIST is not set`, `has a newline or single quote` or `has an entry that is not an email address`: nothing was sent to the server and the running release keeps serving. Set the secret again, with the command above for now. The message never says which entry.
- **The deploy refuses** with `<NAME>_<ENV> has no letter or digit` or `holds a dashboard's mask` (its asterisks or dots were copied), `is a Resend key`, `is a Brevo key` or `is a Mailjet key` (`…, which belongs under another name`), `is not a Mailjet key and its secret (key:secret)`, `has a newline or single quote`, `ends in a backslash` (either would break the env file on the server), or `ALERT_EMAILS_<ENV> is not a list of email addresses`: a secret was pasted wrongly. Nothing was sent to the server. Copy the value again at its provider and set that one secret again, in the place §58 "Where" names (`scripts/deploy-env.mjs`).
- **A secret nobody uses any more: delete it** (`gh secret delete <NAME>_<ENV>`; after §67 step 7 `gh secret delete <NAME> --env <env>`; in between both), never fill it with a placeholder. Every secret the job knows is checked, used or not, so one junk value stops every deploy of that environment.
- **Removing an address** stops a new account only. It ends no account and no session: block the customer in Admin.
- **Somebody listed gets no email:** compare their address with the line in the password manager, letter by letter, then check that a deploy ran after the last change. `ACCESS_ALLOWLIST is blank or has a bad entry` in the web log means that nobody new gets in: set the secret again and deploy.
- **Open to everyone:** (1) a commit with `SITE_ACCESS=open` in `infra/deploy/production.env`, released as in §4; that deploy also takes the list off the server. (2) Check: a signed-out visitor sees `/offers`, `/robots.txt` no longer refuses everything, an unlisted address gets a sign-in link. (3) `gh secret delete ACCESS_ALLOWLIST_PRODUCTION` (after §67 step 7 `gh secret delete ACCESS_ALLOWLIST --env production`; in between both), delete the line in the password manager, close T-28.
- **Close it again:** `SITE_ACCESS=private`, the secret set again (as above), a deploy. Quicker in an emergency: a deploy with `MAINTENANCE=on`.
- **Never roll back past the first release that has the lock** (§5), and never deploy an older SHA. A rollback keeps the last deployed settings, but older code ignores them and is open to everyone. A rollback never opens or closes the site by itself either: that is always a deploy.

## 66. The Google Play reviewers' sign-in (P5-13, C-327)

**Alert:** `auth.review_access_on`, `auth.review_failures`, `auth.review_stopped`, `auth.review_session` (§1).
**Owner:** Badshah for the switch and the Play Console; Claude for the code's hash and the deploy.

One made-up customer account that signs in with a fixed code, so Google's reviewers can open the app (`docs/plans/review-account.md`). Off unless an admin owner turns `review_access` on (`/admin/content` → **Google Play reviewers**: on, off, renew, and why it is closed; it can only be turned on once the server holds the code), and off again 14 days after it was last turned on.

**After a suspected leak, check the moderation queue first** (`/admin/moderation`), before switching off: within a minute of the switch going off the health job deletes what the review account left (its listings and their pictures, requests, feedback, push devices, its own reports). Remove anything illegal in the queue: the decision keeps a snapshot for 2 years and the listing its usual 30 days. What stays by itself until a moderator decides it, for up to 30 days after it ended or ran out (it runs out when the switch goes off, and its photo's public copy goes within the hour): a listing with a photo, one held for its words, one a moderator opened on sight, and all of the account's listings while the seller is open on sight. A listing without any of these does **not** stay, nor does a photo the account took out of its listing itself. An item from a real Play review (source "New seller's first listings", harmless photo): approve it, and the next run deletes the listing once the switch is off. Before switching on, decide any open item of the review account. If someone is using the account right now, switching off can't wait for the whole queue: look at the review account's own listings, then switch off.

**Set the code** (the secret is `REVIEW_CODE_SHA256`, one per environment, each from its own code; only the web containers get it):
1. Claude, on the laptop, makes the code in a file and prints nothing:
   ```bash
   umask 077; f=$(mktemp)
   node -e 'const a="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";process.stdout.write(Array.from({length:32},()=>a[crypto.randomInt(62)]).join(""))' > "$f"
   h=$(sha256sum < "$f" | cut -c1-64)
   printf %s "$h" | gh secret set REVIEW_CODE_SHA256_PRODUCTION           # before §67 step 7
   printf %s "$h" | gh secret set REVIEW_CODE_SHA256 --env production     # from §67 step 4 on
   ```
   **From step 4 to step 7 both lines:** with only the first, the old code stays valid, a leaked one too (§58 "Where"). For staging: `_STAGING` and `--env staging`.
2. Badshah opens that file in their own terminal, saves the code in the password manager (and in the Play Console's "App access"), and says so; Claude then deletes the file. The code never goes into the chat, the repo or a log.
3. Deploy: the same commit or tag again is enough (§4).
4. Check `/admin/content`: the card no longer says that the server holds no code. A web log line `REVIEW_CODE_SHA256 is not the SHA-256 of a code` means that the secret is malformed. If the code itself was stored instead of its hash, it has been in places it must never be: make a **new** code (steps 1 and 2), then deploy. Otherwise set the hash again and deploy.

**Missing, empty or malformed never stops a deploy or a start:** the sign-in is off, nothing else changes. Only what §65 lists for every secret (a line break or single quote, a backslash at the end, a dashboard's mask, no letter or digit) stops the deploy, before anything is sent.

**Remove the code** (the app no longer needs Play reviews): switch `review_access` off, wait about a minute, `gh secret delete REVIEW_CODE_SHA256_<ENV>` (after §67 step 7 `gh secret delete REVIEW_CODE_SHA256 --env <env>`; in between both, or the other one keeps the code alive), deploy, delete the code in the password manager.

**Rotate the code** (after `auth.review_stopped`, a suspected leak, or a change in who can open the Play Console). A new code doesn't end a session opened with the old one, which lives up to 2 hours, so the order matters:
1. Switch `review_access` off.
2. Wait for one run of the health job, about a minute: it deletes what is left of the account's sessions.
3. A new code as in "Set the code", steps 1 and 2, **in both places while both exist** (it replaces the old one in the Play Console; in the password manager keep the old one, marked "old", until step 5 is done).
4. Deploy, so that the web server reads the new value, and wait until that deploy is green. Until then the server still takes the old code: leave the switch off.
5. Only if a Play review is running: switch `review_access` on again, then check at once that the old code is refused at `/review-sign-in` ("That didn't work"). If it still signs in, switch off and look at the deploy. Then delete the old code from the password manager.

## 67. Staging's and production's secrets in their own GitHub environments (404, H-149)

**Alert:** none (a planned, one-off change).
**Owner:** Claude; Badshah for the one-day token (H-149).

What goes where, what GitHub does and the undo of each step: `docs/plans/secrets-split.md`. No Deploy may be running at steps 4, 6 and 7. Values are never shown, only names.

1. **Before this lands on main,** make both environments, `main` only:
   ```bash
   for e in staging production; do
     echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
       gh api -X PUT "repos/weddydev/moz-reward/environments/$e" --input - --jq .name
     gh api -X POST "repos/weddydev/moz-reward/environments/$e/deployment-branch-policies" -f name=main -f type=branch --jq .name
   done
   ```
   Check: `gh api repos/weddydev/moz-reward/environments/<env>/deployment-branch-policies --jq '.branch_policies[].name'` says `main` and nothing else, for both. "Main only" keeps out other branches, not people: whoever can write to the repository can push to `main` and so reach these secrets (branch protection: HUMAN_TASKS, question 22).
2. **Land it.** The next staging deploy is green on the old secrets. "Branch … is not allowed to deploy" means that the rule of step 1 is wrong.
3. **Names first** (steps 3 and 4 ran on 2 Jan 2027; their script and workflow went with step 6, `git log -- scripts/secrets-copy.mjs`): `node scripts/secrets-copy.mjs check`. A name it doesn't know, or one that is gone, is corrected in the script and the workflow before going on. Then Badshah does H-149.
4. **Copy.** Straight before it, the names again: `node scripts/secrets-copy.mjs check` (a secret may have come or gone since step 3; it must pass). Then `gh workflow run secrets-copy.yml --ref main`. Worked when all four jobs are green ("every copy equals its original") and `gh secret list --env staging` and `--env production` show the 31 and 33 names of the plan. Red: nothing is broken, read which name; the run can be started again.
5. **The token goes:** Badshah deletes it on GitHub, Claude runs `gh secret delete ENV_COPY_TOKEN`.
6. **Clean-up commit:** take the fallback out, delete the one-off files, then drop `COPY_JOBS`, `FALLBACK` and `endingProblem` from `scripts/lib/workflow-secrets.ts` with their test cases, and close T-40:
   ```bash
   perl -pi -e "s/ \|\| secrets\[format\('[A-Z0-9_]+_\{0\}', needs\.resolve\.outputs\.suffix\)\]//" .github/workflows/deploy.yml
   perl -pi -e 's/ \|\| secrets\.BASIC_AUTH_PASSWORD_STAGING//' .github/workflows/scheduled.yml
   git rm .github/workflows/secrets-copy.yml scripts/secrets-copy.mjs scripts/secrets-copy.test.ts
   ```
   Land it, then one staging and one production deploy (§4), both green with their usual checks. Messages like `staging's AUTH_SECRET is not set` mean the secret `AUTH_SECRET` in the environment `staging`; an older commit deployed by hand, and `moz-deploy` on the host, still say `AUTH_SECRET_STAGING` for it.
7. **Delete the old ones, only when step 6 is proven on both and talha.syed has answered the GitHub Pro question** (HUMAN_TASKS, question 21; it can't be undone at GitHub): first see that the password manager holds them, then
   ```bash
   gh secret list --json name --jq '.[].name' | grep -E '_(STAGING|PRODUCTION)$|^DEPLOY_SSH_KEY$' | while read -r n; do gh secret delete "$n" < /dev/null; done
   ```
   Check that the repository-wide list is empty: `gh secret list --json name --jq 'if length == 0 then "empty" else .[].name end'` says `empty`. A name it still shows is one that any workflow on any branch can read: move it or delete it. Then one more staging deploy is green, and the "before" and "in between" commands of §58, §62, §65 and §66 come out of this file.

**Before the repository goes private (C-43):** GitHub Pro first. On the Free plan a private repository's environments are ignored, so every deploy would stop with "… is not set" (the running release keeps serving). Public again, or on Pro, they are back.

## 68. Fresh UK demo shops on production (P6-01)

**Alert:** none (a planned operation; a failed mail or PDF shows as `health.failed_jobs`, §25).
**Owner:** an admin owner or finance admin activates; an admin owner or support rejects an application or sends the invite again (a finance admin can't); each shop owner applies themselves; Claude checks.

The UK demo shops start again on production as new shops; nothing is copied from staging (DECISIONS 23 Dec "P6-01"). **There is no command:** each shop goes through `/join`, approval and the owner's invite like any real shop. The shop-move tool (`moz-shop-move`, `shop-move`) is never run, not even its dry run. `db:seed` and the demo accounts refuse production. Shops outside the UK from the demo are not set up here.

**Before the first shop, all of these:**
1. The client has said yes to starting fresh (H-99), and a developer has given the word for P6-01.
2. Production shows the app, not the maintenance page, and is still private (§65). An admin owner can sign in with an authenticator app (a passkey alone can't activate, §25).
3. The platform's invoice details are saved (H-59, `/admin/plans` → Invoice details). Every activation issues a real, numbered invoice that can't be deleted.
4. Decided by the humans: each shop's plan, dates and amount (the form needs at least 1p). Don't take the demo's £0.01 over without that decision.
5. Every shop has its own email address for its owner (one application per address in 24 hours) and its own new NFC tag; activation needs the tag's ID. The demo's sticker can't stay: it holds a link to staging (`/t/<id>`), and the new one must hold production's.
6. **The owners' addresses and the first customers' are on the private list, and a deploy ran after the change** (§65). While the site is private `/join` is closed to signed-out visitors, and a customer who isn't listed can't open an account to join a shop.

**For each shop:**
1. The owner opens `https://app.mozrewards.com/sign-in`, signs in with the listed address, then opens `/join` and sends the form. They tick the Shop Terms themselves; nobody does it for them. Check: the page says it has arrived and a confirmation email comes.
2. The admin opens **Applications**, compares the details with the shop, sets plan, dates, payment and tag, and presses **Activate shop** (authenticator code). Set the Expires box by hand: it starts one month ahead. Refused: §25; nothing was written.
3. The owner opens "Set up your account" in the "approved" email (7 days; after that an admin owner or support presses **Re-send owner invite** and confirms with a code from their authenticator app). They already have an account without a password from step 1, so if that sign-in is more than 15 minutes old the invite first asks them to confirm their email. Then the owner sets a password and two-step sign-in, and lands on the dashboard.
4. The owner sets hours, photos and rewards, and prints the new QR code. **The demo's QR code and its NFC sticker both lead to staging: take both down at the till** and put up the new ones.
5. Checks: the shop is active on `/admin/shops`, the plan ends on the chosen date, the invoice downloads, `/s/<code>` shows the shop signed in and the closed page signed out, the new NFC sticker (tap it) opens production, and one listed customer joins and gets gold for one approved request.
6. The System page has no failed job and Sentry nothing new.

**Undo:** before activation, an admin owner or support **rejects** the application with a reason. After it, **suspend** the shop (ADMIN_GUIDE §4): its page closes and nobody can join or earn; **restore** brings it back. A wrong invoice gets a credit note (§26), never a deletion. No shop or customer is deleted by hand.

**When all shops run:** staging's copies, its login, `DEMO_MODE` and the weekly reset are separate steps, each on a human's word (T-23, T-24, T-32, T-33; C-324 and C-325 first). Then the shop-move tool leaves the code (T-34).
