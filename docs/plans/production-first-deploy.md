# Production: first deploy, and closed to strangers (go-live points 5, 7 and 8)

Lane A, 29 Dec 2026. **On paper only:** nothing here is started, and points 5 and 7 need talha.syed's yes (given 29 Dec for point 5 and steps 7.0 to 7.5, §6). Read from `origin/wip/P5-12` (`a096d616a`), `origin/wip/fu-B-signout` (`7285de2f`) and main. "(unverified)" = general knowledge or a note, not checked in a file or on the server.

**Two rules for the whole plan**
1. **Staging keeps all its data and stays as it is** (talha.syed). §4 lists everything that could touch it.
2. **The lock of point 8 is live before the maintenance page comes off.** The page covers the whole app host, `/api/health/*` included. Backups, a restore, mail and a rollback can be proven behind it; Google sign-in, an upload, a notification, UptimeRobot and the first admin's sign-in can't.

## 1. Ready or missing

Names from `gh secret list` (29 Dec) against `scripts/deploy-env.mjs` and `src/server/env.ts`. No value was read; a name doesn't prove its value.

| What | State | Who |
|---|---|---|
| Required app secrets `*_PRODUCTION`: `AUTH_SECRET`, `DATA_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, `MEMBER_QR_SIGNING_KEY`, `HEALTH_TOKEN`, `EMAIL_API_KEY`, `EMAIL_FALLBACK_API_KEY`, `TURNSTILE_SECRET_KEY`, `ALERT_EMAILS`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `DB_OWNER_PASSWORD` | present | – |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `CLOUDFLARE_TUNNEL_TOKEN`, `UMAMI_APP_SECRET` | present | – |
| Storage: `S3_ENDPOINT`, and the pairs `S3_*`, `S3_PRIVATE_*`, `AUDIT_S3_*`, `R2_BACKUP_*` | present | – |
| Optional: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SENTRY_DSN`, `CLOUDFLARE_ANALYTICS_TOKEN`, `UPTIMEROBOT_READONLY_KEY` | present | – |
| Bucket names, region, `cdn.` address, `AUDIT_S3_BUCKET` in `production.env` | **missing on main**, right on `wip/fu-B-signout` (H-141). Without them the deploy passes, with no uploads | Lane B lands it |
| Addresses, proxy, email, `VAPID_SUBJECT`, `SECURITY_*`, `MAINTENANCE=on` in `production.env` | present, match the schema | – |
| `BACKUPS_ENABLED`, `SYNTHETIC_ENABLED` | absent, correct for now (7.6, 7.7) | Lane A |
| `EMAIL_DAILY_CAP` | built on `wip/fu-A-w2`: staging 300, production 100 until launch (T-27), on the same Resend and Brevo accounts (100 + 300) | D4, lands with the next release |
| `NEXT_PUBLIC_SENTRY_ENABLED` | built on `wip/fu-A-w2`: on in production's image, off in staging's (one image per environment) | D5, lands with the next release |
| `ADMIN_IP_ALLOWLIST` | never passed (known, FOLLOWUPS) | D6 |
| `NEXT_PUBLIC_UMAMI_*`, `ANDROID_CERT_FINGERPRINTS`, `PLAY_STORE_URL`, `DATA_ENCRYPTION_OLD_KEYS` | absent, fine for now | later |
| Break-glass admin (H-105, second half) | **missing**: its mailbox isn't chosen. No other way to make production's first admin was found | D7, then Badshah |
| Point 8's lock | built on `wip/fu-A-rel29`; `SITE_ACCESS=private` is in `production.env` | lands with the next release |
| `ACCESS_ALLOWLIST_PRODUCTION` | **set** 29 Dec (H-144). A deploy with the lock refuses without it | Badshah |
| `wip/P5-12` | not on main; CI 52353554793 still running at 00:05 IST | Lane A |
| Release 2 of the Tunnel move (staging without 443) | **not made** (`p5-12-f.md`) | Lane A |

## 2. Point 5: the server session on staging

Any hour (talha.syed, 29 Dec, §6 D2), inside `pnpm parallel staging freeze`, by lane A. Not between 02:15 and 04:45 UK (dump, Sunday base backup, 04:30 reboot). First write down the running release and the `staging` DNS record.

| # | Step | Changes | Check | Undo |
|---|---|---|---|---|
| 0 | **talha.syed:** load the SSH key on the Mac | – | `ssh talha@<VPS> sudo -n true` | – |
| **1** | **Fresh backup:** `sudo moz-backup run staging` | adds one encrypted dump to the backup bucket | exit 0; the new file, its time and size listed in the bucket. **No new file → stop here** | – |
| **2** | **"Before" count** (below) | nothing, read-only | saved on the Mac | – |
| 3 | `scp -r infra talha@<VPS>:moz-infra` from the `wip/P5-12` checkout, `sudo bash moz-infra/host/harden.sh`. **Before landing the branch:** the installed `moz-deploy` refuses the Tunnel role | host scripts, timers, system packages; Docker restarts if its settings changed | `sudo moz-origin-firewall mode` → `open`, `check` → `ok`; `systemctl is-enabled moz-seed-reset.timer` → `disabled`; staging and website answer | `sudo moz-origin-firewall open`, **then** `harden.sh` from main's checkout |
| 4 | `sudo moz-backup wal-on staging` | starts a new WAL folder and takes a base backup | new folder in the bucket; `last_archived_wal` moves | `wal-on` again; `wal-off` only stops archiving |
| 5 | `pnpm backup:verify --env staging --key-file - --wal --target-time <after 4>`, once more for a time before 4, and once without `--wal` for step 1's dump (RUNBOOK §6). **Badshah: key passphrase, `restore` token** | nothing on the server; restores into a throwaway container on the laptop | `backup:verify: PASS` each time | – |
| 6 | Land `wip/P5-12`: its Deploy is release 1 (Tunnel beside 443) | staging gets `cloudflared`; Caddy recreated | Tunnel healthy; pages as before | Deploy `action=rollback` |
| 7 | A second commit on main, deployed | the previous release has the Tunnel too | `sudo moz-deploy status staging` | – |
| 8 | **Badshah:** "Always Use HTTPS" if the smoke warned; then edit the `staging` record **in place**, A → proxied CNAME to the `moz-staging` tunnel, and add the hostname. Look first whether both are allowed while the old record exists (not confirmed) | traffic goes through the Tunnel; the address stays the same | a made-up path shows under the Tunnel's logger, not 443's; `sudo moz-deploy synthetic staging` passes | edit the record back |
| 9 | `sudo moz-origin-firewall close` | the Tunnel is the only way in | `check` → `closed`; staging answers | `sudo moz-origin-firewall open` |
| 10 | Release 2 (no 443), after its own CI | port 443 gone | the four proofs of RUNBOOK §54 step 8; HTML never `HIT` | roll back to release 1 |
| **11** | **"After" count**, compared with 2 | nothing | rule below | – |

Between 8 and 9, deploy no commit from before the Tunnel. If staging stops answering, undo from the latest step backwards.

**The before/after count.** One read-only session in staging's Postgres (`SET default_transaction_read_only = on`): the number of rows of **every** table in `public`, plus the applied migrations; numbers only, no personal data. Read the main ones first: `users`, `shops`, memberships, the points ledger, visits, rewards, offers, announcements, listings, uploads. Photos: object count and size of `moz-rewards-staging` and `moz-rewards-private-staging` from Cloudflare's R2 page (**Badshah**, or a read-only listing).
**Rule:** people use staging, so numbers may rise. A lower number in any table or bucket stops the work until it is explained by a scheduled clean-up (expired sessions, old notifications, `incoming/` and `exports/` files older than 2 days). A main table going down is never "expected".

**Is staging down?** Only for moments: recreating Caddy fails new requests for 4 to 5 s (measured, RUNBOOK §4), at steps 6 and 10. Steps 3, 4 and 9 have no planned downtime; that was never measured on this server.

**The marketing website (`moz-website`, same server):**
- **Firewall:** it publishes no port and has its own tunnel; closed mode only drops incoming connections that Docker redirects to 80 or 443. Look at the website after 3 and 9.
- **Docker restart:** our settings have `live-restore`, so containers keep running if it is already active (`docker info` first).
- **Reboot** (04:30 UK, only when an update needs it): it goes down with staging. Its restart setting isn't in this repo (unverified).
- **Memory:** `infra/RESOURCES.md` counts 12.9 of 16 GB for production and staging and **leaves out the website's 1.6 GB**: 14.5 GB of limits together. Look at `free -m` before point 7.

### Conditions for steps 3 and 4 (security review, 29 Dec 2026: GO with these)

- **Copy:** never `scp` onto an existing folder (it nests, and the OLD `harden.sh` runs). Use a new name, `moz-infra-<sha>`, and compare hashes on both sides. First copy `/usr/local/sbin/moz-*` and the `moz-*` systemd units aside: the exact way back (main's scripts are newer than the host's too; last recorded run `de41bec7`, 17 Dec).
- **Before, read-only:** `apt list --upgradable` · `docker info -f '{{.LiveRestoreEnabled}}'` · `ls -d ~/moz-infra*` · `sudo sha256sum /usr/local/sbin/moz-*` · `sudo ufw status numbered` (only 22/tcp) · `/etc/ssh/sshd_config.d/00-moz.conf` for edits by hand · `docker ps` with uptimes · every container's restart policy · `docker exec -u postgres moz-staging-postgres-1 /usr/local/bin/moz-walg cluster-id` (digits; 64 → no step 4) · `free -m`, `df -h`.
- **`harden.sh` runs a full `apt-get upgrade`. NO-GO for step 3** if `live-restore` isn't true, or if a minor or major update of docker or containerd is pending: containers might restart, so talha.syed decides. A kernel update means a reboot at 04:30 UK on a later night: say so in the report.
- **Run it** with a second SSH session open, one multiplexed connection (ufw blocks the sixth within 30 s), under `nohup` with its output in a file, no Deploy running. Apt lock → run it again. Finished before 01:45 UK (07:15 IST).
- **After:** hashes equal the branch · `moz-origin-firewall mode` → `open`, `check` → ok · container uptimes not reset · `moz-seed-reset.timer` disabled · `/var/run/reboot-required` · a new SSH login · staging and `mozrewards.com` answer. **Never `close` before release 1.**
- **`wal-on`:** staging may be slow for some minutes; it holds the deploy lock. Base backup fails → run it again. SSH drops → look for a running wal-g first. Step 5's "after" time lies after the base backup **ended**. Then `pg_stat_archiver`: `last_archived_wal` moves, `failed_count` doesn't.
- Lane B's first Deploy after it: watch `write-env backup` (pins the R2 endpoint) and the worker (starts without the auth login).

### Result of steps 1 to 4 (29 Dec 2026, 04:33 to 04:44 IST)

Release on staging `225a3ee7f`, previous `89f628b6f`; `staging` answers through Cloudflare's proxy (the record itself, seen only in Cloudflare, was not read).

- **1, backup:** exit 0; `staging/dumps/2026-12-28/moz-20261228T230346Z.dump.gpg`, 12,374,272 bytes, listed in the bucket by the script with size and checksum.
- **2, "before":** 114 tables, 162 migrations; photos 136 public and 142 private objects. Numbers on talha.syed's Mac, `~/moz-server-session-2026-12-29/`.
- **3, `harden.sh`:** 17 s, exit 0, 6 changes: four security updates (curl, sudo), the three host scripts, one unit, **and Badshah's `authorized_keys`**: their second key (H-133) was only on the server, so it went; put back within about two minutes, both fingerprints checked; now in the repo on `wip/P5-12` (KI-294). Docker did not restart, no container did, no reboot needed (the kernel update is held back). Hashes equal the branch, firewall `open` and `ok`, seed reset timer disabled, a new SSH login works.
- **4, `wal-on`:** 52 s, new folder `staging/wal/7708398686565969946-20261228T230732Z/`, base backup written 23:08:24 UTC; archiving moves on after it, no new failure.
- **11, "after":** the same number in every table and both buckets. Staging's pages, its synthetic check and `mozrewards.com` answer. Not looked at: signed-in pages, Sentry, a login from Badshah's laptop.
- **The way back:** the old scripts and units are in `/root/moz-before-harden-20261229` on the server.

**Step 6, 30 Dec 2026, 15:03 IST: release 1 is on staging** (`8a144094a`, Deploy 52721092413; way back `dbca4d9d1`), after a new dump and count; no table and no bucket went down. `cloudflared` healthy, firewall still `open`. Next: step 7.

**Release 2** is `wip/P5-12-r2` (`2ef0d2f04`), security review passed, three LOW. Before it lands: `--retry 3 --retry-all-errors` on the redirect check in `deploy.yml` and that check after the direct-IP probe; SECURITY's "not live" line; `scripts/rehearsal.ts` closes the origin firewall before its staging release; "Always Use HTTPS" on. **The first three are in `5084b3e84`, reviewed 29 Dec: approved, CI 52407780876 green.** With its next rebase: `--retry-max-time 60` on the redirect check (`deploy.yml`; a long `Retry-After` could hold the job until its 45 minutes are over). By hand before `moz-origin-firewall close`: see that DNS really uses the Tunnel (RUNBOOK §54 step 5), no script can check it.

## 3. Point 7: production up

**Needs first:** point 5 finished with an equal count, H-141 on main, talha.syed's yes, green CI on the exact commit. Server steps run inside the same freeze.

| # | Step | Check | Undo |
|---|---|---|---|
| 7.0 | Staging: backup and "before" count again (steps 1, 2), unless both are from the same night | as there | – |
| 7.1 | `free -m`, `df -h`; `sudo moz-deploy init-env production` (folders, passwords, timers; no container) | `sudo moz-deploy status production` | disable its timers |
| 7.2 | **H-144 done first** (the deploy refuses without the list). Release 1, with the lock, `MAINTENANCE=on`: tag, then `gh workflow run deploy.yml -f environment=production -f action=deploy -f sha=<sha>` | smoke sees the 503 page; containers healthy; `docker stats` within limits; no port published | nothing to go back to yet: stop the `moz-production` containers, keep volumes |
| **7.3** | **Staging "after" count**, compared with 7.0; staging's pages and the website | the rule above | stop production, find out |
| 7.4 | `sudo moz-deploy pin-tunnel production` with the dashboard's id; change Umami's first password at `stats.` (it ships with a known one, unverified) | "unchanged"; a stranger gets the Access page | – |
| 7.5 | `sudo moz-backup wal-on production`, `sudo moz-backup run production`, then `backup:verify --env production`, dump and `--wal` (**Badshah: passphrase, production's `restore` token**) | PASS twice; a delete refused in both folders (H-119) | `wal-off production` |
| 7.6 | Release 2, page **still on**: `BACKUPS_ENABLED=true` (the lock is on main since 29 Dec, so release 1 already has it). Then **the rollback proof** here: roll back, then forward. Then one test alert, one email through Resend and one through Brevo **from the server** | `status production` each time (the rollback job has no smoke); both inboxes; no backup alert | – |
| 7.7 | Release 3: `MAINTENANCE=off`, `SYNTHETIC_ENABLED=true` | the deploy's synthetic checks; §5's proof **at once** | **deploy** a commit with `MAINTENANCE=on` |
| 7.8 | Break-glass admin (RUNBOOK §48): `generate`, import (**Badshah**), `create`, sign in once; invite the real admins | alert mail, audit row | `remove --confirm` |
| 7.9 | UptimeRobot monitors for production's three health addresses | down and up messages reach both | delete them |
| 7.10 | Badshah's sitting, below; then the staging count once more | every line ticked | – |

**A rollback doesn't bring the maintenance page back.** `cmd_rollback` never rewrites `caddy.env`, so `MAINTENANCE` stays as last deployed. Rolling back from release 3 to a release without the lock would open the app to everyone. That is why the lock ships in release 2, and why release 1 is never deployed again after 7.7.

**Badshah's one sitting (after 7.7):** passkey for their admin account · Google sign-in on `app.` (H-139) · email sign-in · a photo upload, seen on `cdn.` · install on a phone, allow notifications, receive one with the app closed · Google's three branding links to production (T-36) · UptimeRobot on both phones. Claude looks for `cloudflareinsights` (H-117). The passphrase of 7.5 fits the same day.

## 4. What could touch staging's data

Staging and production have separate Compose projects (`moz-staging`, `moz-production`), so separate database volumes, settings folders, Redis and images; the buckets have different names.

| Step or command | What the code does | How it is avoided |
|---|---|---|
| **Demo seed at every staging Deploy** (`cmd_release` → `run_demo_seed`; steps 6, 7, 10) | No `--reset`: adds **missing** demo rows, keeps existing ones and changed passwords, fills an empty Google place id on the five demo shops. A demo row somebody deleted can come back. The same as at every Deploy today | nothing new; the count shows it. Never add `--reset` |
| **`seed-reset staging`, `moz-seed-reset.timer`, `db:seed --reset`** | **Deletes** demo accounts and shops with their files | `DEMO_RESET=off` in `moz-deploy` refuses it and `init-env staging` turns the timer off. Step 3 checks the timer. Never run |
| Migrations at a Deploy | expand-only; the linter refuses destructive ones without a `-- contract:` line | read the migrations between staging's release and the new commit |
| `prune` after a release | removes old `moz-rewards-<env>` and `moz-postgres` **images** and their release folders; no volumes | current, previous and newest 3 stay |
| `wal-on staging` | new folder; the old one stays, but later WAL goes only to the new one | base backup at once; step 5 proves both sides of the switch |
| `wal-off staging` | stops archiving: **no point-in-time restore for that time** | not used, except on a fault |
| Lifecycle rules (Cloudflare) | backups deleted after 35 days; `incoming/` and `exports/` after 2 days | already so today; no rule on a staging bucket is touched |
| A changed Postgres image | database container restarts on the same volume | step 1's backup first |
| `write-env staging` at a Deploy | writes staging's settings again from GitHub. A changed `DATA_ENCRYPTION_KEY` or `BLIND_INDEX_KEY` would make stored details unreadable | no `*_STAGING` key is changed; H-104 isn't part of this |
| `docker compose down -v`, `docker volume rm`, `docker system prune` | **would delete volumes**; no script here runs them | never typed on the server |
| `restore-host.ts`, the shop-move tool | write into, or read from, a real database | not part of this plan |
| Typing `staging` for `production` in a server command | acts on the wrong one | commands written out in full and read back first |
| Cloudflare changes | a wrong record takes staging offline; no data is lost | only the `staging` record at step 8; in point 7 only `app`, `stats`, `cdn`. Never `cdn-staging` or staging's Google client |
| Shared processor, memory, disk, email limit | a full server or mail limit slows or stops staging | `free -m`, `df -h` before 7.2; D4 |

## 5. Point 8: closed to strangers

**Build brief: `private-production.md` (design check 29 Dec 2026: GO).** The secret `ACCESS_ALLOWLIST_PRODUCTION` (H-144) has to be set before the first production deploy that contains the lock, or that deploy refuses. If the lock lands before step 7.2, **release 1 already has it**: H-144 comes before 7.2, and no production release without the lock exists. Setting, changing and opening: RUNBOOK §65.

When this was compared (before the lock) there was no sign-up switch, invite list or bypass in the code. Customers are created by an email link or Google (`src/server/auth/auth.ts`, `user.create.before`), staff and admins by invite. There is no payment or email webhook route; the outside caller is Gmail's unsubscribe POST.

| | A. Cloudflare Access before `app.` | **B. Allowlist in the app** | C. Maintenance page with a bypass |
|---|---|---|---|
| Stranger can't sign up | yes | yes, both ways refused in one place | yes |
| Stranger can't read anything | yes | only with the public shop, offers and Market pages closed too: part of the work | yes |
| Installed app, service worker | at risk: when Access's session ends, background requests get its login page (unverified) | unchanged | at risk: an installed iPhone app may lack the browser's bypass cookie (unverified) |
| Notifications | sent; opening one may land on Access's login | unchanged | as above |
| Google and email sign-in | a second login first | unchanged | link must open where the cookie is |
| UptimeRobot, synthetic checks, Gmail unsubscribe | blocked without exceptions; RUNBOOK §52 forbids a bypass for the checks | unchanged | blocked without exceptions |
| Cost | free up to 50 people (unverified) | free | free |
| Effort | dashboard, exceptions to maintain | one security-reviewed change | Caddy change and tests |
| Opening later | delete the rule; the real setup is first tested then | one setting and a deploy | remove the bypass |

**Recommended: B.** Only B leaves the installed app, notifications and checks exactly as customers will have them, so point 7's proofs stay valid after opening.

**The work as built** (sensitive: design check, `gate:task`, full review, tests first; T-28)**:**
1. `SITE_ACCESS=private` in `production.env`, and the GitHub secret with the allowed addresses (personal data, never in the repo); both reach the web process only. The deploy refuses a missing or malformed list; at run time an unreadable list lets nobody new in.
2. New customer accounts only for a listed address; no email link to anyone else without an account. The same answer to everyone. Existing accounts keep working. Staff and admin invites need no listing: the invited person sets a password on `/staff/invite`.
3. Signed-out visitors get a "not open yet" page (`/not-open`) on shop, offers, Market, `/s/`, `/t/` and `/join` pages, judged on the real session, not on a cookie being there. Open stay: landing, sign-in, legal, invites, health, app files, unsubscribe. `robots.txt` refuses all.

**Human part:** Badshah types the addresses into `gh secret set` (H-144).

**Proof, right after 7.7, from outside our networks:** an unlisted email → no mail, no account; an unlisted Google account → refused, no row in `users`; every public shop, offers and Market address → the closed page; a listed address signs in, installs and gets a notification; synthetic checks pass.

## 6. Decisions for talha.syed

**Answered by talha.syed, 29 Dec 2026.**

| | Question | Suggested | Answer |
|---|---|---|---|
| D1 | How production is closed to strangers | B; the maintenance page stays until it is live | "Whichever is best", not much work, and mostly Claude's work: **B**, kept small |
| D2 | Yes to the server session, and which quiet hour, with Badshah reachable for the passphrase; a few seconds of staging downtime accepted | first evening both are free, finished before 02:00 UK | **Yes, at any hour**: staging is not in use right now and this must not hold us up. The freeze, the backup and the counts stay, and so does the 02:15 to 04:45 UK gap (the server's own backup and reboot). Holds until talha.syed says staging is in use again |
| D3 | May 7.0 to 7.5 follow on another day without a new yes | yes, if point 5 ended with an equal count | **Yes**, on the condition suggested |
| D3b | May 7.6 to 7.9 follow once every step before them has passed | yes | **Yes**, left to Claude (talha.syed, 1 Jan 2027, 12:00) |
| D4 | Split the shared daily email limit | production 300, staging 100 | **Left to Claude by talha.syed, 29 Dec: staging 300, production 100 until launch;** then production gets nearly all of it (T-27) |
| D5 | Browser error reports on for production before the page comes off | yes | **Yes** |
| D6 | Limit admin sign-in to known IP addresses | not while private; two-step stays | **No**, not wanted; two-step sign-in stays |
| D7 | Mailbox of the break-glass admin (question 11) | the shared Gmail behind `security@` | **The shared test mailbox for now**; after launch it goes to the client (T-26, C-234) |
| D8 | Who is on the first list | both developers and their test addresses, not the client | **Yes**, as suggested |

## 7. Before the yes to the server session

**Can go on now:** read CI on `wip/P5-12` · lane B lands H-141 · build release 2 of the Tunnel move on its branch · after their decisions, build D4, D5 and B and land them, switched off on staging · the website's memory in `RESOURCES.md` · the script for the count, tried on a laptop · the list of addresses, D7's mailbox.

**Can't:** land `wip/P5-12` (staging's Deploy would stop until `harden.sh` has run) · anything over SSH · the `staging` DNS record · `init-env production` or a production deploy · 7.6 to 7.10.

## 7. Read-only preflight, 2027-01-01 00:48 IST: GO for 7.0 to 7.4

Where this section differs from §1 to §3, it wins (H-141, the email limit, Sentry, the lock, `wip/P5-12` and release 2 are all on main since; `infra/RESOURCES.md` counts the website now; release 1 has the lock, so line 107's case can't happen).

- **Times:** finished before 07:15 IST (01:45 UTC) or started after 10:15 IST. **The server reboots by itself at 04:30 UTC (10:00 IST) on 1 Jan** (kernel 6.8.0-163): staging, website and production are away for about 1 to 3 minutes; look at all three afterwards.
- **Checked:** every secret name production needs is set (repo secrets, no GitHub environments, so nothing stops the run); `production.env`: maintenance on, `SITE_ACCESS=private`, own buckets, email limit 100. On the server nothing of production exists yet; host scripts and units equal main, so no `harden.sh`; 14.4 GB memory and 180 GB disk free; limits together 14.5 of 15.6 GB. Both Tunnel hostnames exist (`app.` answers 530 until a connector runs, `stats.` goes to Cloudflare Access).

`S` = `ssh talha@72.61.17.208`. After the tenth batch is on staging and checked; lane B told not to land.
1. **7.0:** `pnpm parallel staging freeze "production first deploy"`; `S sudo moz-backup run staging`; a new "before" count and photo list (`count.sql`, `photos.mjs`) in a new folder.
2. **7.1:** `S sudo moz-deploy init-env production`, then `status production`. Undo: `sudo systemctl disable --now moz-backup@production.timer moz-basebackup@production.timer moz-synthetic@production.timer`. Don't leave it here without 7.2: production's 02:30 UTC dump would fail, in the journal only.
3. **7.2:** `<sha>` = a merge commit on main whose push CI is green (not a progress commit). `git tag -a v0.1.0 <sha> -m "v0.1.0"`, push the tag, `gh workflow run deploy.yml -f environment=production -f action=deploy -f sha=<sha>`. Check: green, `app.` 503 with `Retry-After`, `stats.` still at Access, all `moz-production` services up, no published port, `docker stats` within limits. Undo: `sudo docker compose -p moz-production stop`, **never `down -v`**; a first release has no rollback.
4. **7.3:** the closing check of staging (`after.sh`) and the counts against 7.0. Lower → stop production, find out why. Then `pnpm parallel staging open`.
5. **7.4:** `S 'sudo cut -c1-8 /etc/moz/production/tunnel-id'` → `ce0d6bfd`. The full ID and Umami's first password are Badshah's (H-147).
6. **7.5 without a person:** `S sudo moz-backup wal-on production`, `S sudo moz-backup run production` (also proves the refused deletes). Undo: `wal-off production`. The two restores are Badshah's (H-147).
- **Until 7.6 switches `BACKUPS_ENABLED` on, a failed production backup tells nobody:** read `journalctl -u moz-backup@production` daily.
- Both environments share one deploy lock: a staging Deploy waits up to 15 minutes, then fails; staging's synthetic check skips meanwhile.
- **Never run on this server before:** production's image, its limits and Umami; a first failure is likeliest there.
