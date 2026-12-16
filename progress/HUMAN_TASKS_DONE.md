# HUMAN TASKS — done (archive)

Finished human tasks, moved out of `progress/HUMAN_TASKS.md` on 23 Nov 2026 so the open list stays short. Nothing here needs action. When a task in `HUMAN_TASKS.md` is finished, Claude moves its row (and its steps, if any) here in the same commit: a row at the top of the **Log** and a line in the **Index**.

- **Index**: every finished ID in number order, with where its leftover went (a follow-up ID in `HUMAN_TASKS.md`, if any).
- **Log**: the full record (what was done, who, when, what Claude checked), newest first.
- **Steps as followed**: the original step-by-step instructions, kept as a record of how each was set up (useful when production repeats a staging step, e.g. H-40 for the production origin certificate).

## Index

| ID | Task | Done | Leftover (open in HUMAN_TASKS.md) |
|---|---|---|---|
| H-31b | Renovate creates updates | 16 Dec 2026 | First normal updates Monday 21 Dec |
| H-38, H-61, H-68 | Old branches and two unused secrets deleted | 16 Dec 2026 | Later merged branches aren't on these lists (a new task when wanted) |
| H-107 | `security@mozrewards.com` receives mail | 16 Dec 2026 | — |
| H-111 | Read-only usage keys for Cloudflare R2 and UptimeRobot | 16 Dec 2026 | Lane A: the hourly check and its 70% alert test (P5-12) |
| H-103 | Write-once R2 buckets and keys for the audit-log export | 16 Dec 2026 | Claude: switch the export on (staging with the P5-A close; production in P5-12) |
| H-46 | Cloudflare rate-limit rule on `/s/*` | 16 Dec 2026 | — |
| H-109 | Secret scanning and push protection turned on for the public repo | 16 Dec 2026 | Look at the alert page once more on 17 Dec |
| H-124 | Staging Android app checked on two real phones (P5-04) | 16 Dec 2026 | H-125 (Play closed test) |
| H-123 | Android SDK licence accepted; first staging app built and signed (P5-04) | 16 Dec 2026 | H-124 (phone test) |
| H-122 | Android upload key created, password and key file backed up (P5-04) | 16 Dec 2026 | H-123 (licence, first build) |
| H-121 | P5-02 on staging, signed in: install, offline card and Wallet, nothing left after sign-out | 16 Dec 2026 | — |
| H-120 | Staging site login file for lane B's Claude (`~/.config/moz/staging-auth` in WSL) | 14 Dec 2026 | — |
| H-100 | Approval given for the demo listing photos (free Pexels photos, or generated); the work is Claude's | 14 Dec 2026 | — (Claude's work: C-224, P5-14) |
| H-13 | Real-device demo checks (closed by the human; last round 13–14 Dec) | 14 Dec 2026 | — (P5-14's round rides on `/phase-complete` and C-224) |
| H-14 | Demo notes to the client (closed by the human; last round 13 Dec) | 14 Dec 2026 | — (P5-14's notes ride on `/phase-complete` and C-224) |
| H-26b | Backup private key off the Windows laptop's GnuPG keyring (closed by the human) | 14 Dec 2026 | — |
| H-45 | UptimeRobot staging monitors and alert contacts for both developers | 14 Dec 2026 | — |
| H-72 | Demo 4 real-device checklist (P3 close; H-13's P3 round) | 14 Dec 2026 | — |
| H-67 | Real-device push check (P3-07), closed by H-72 steps 2 and 4 | 14 Dec 2026 | — |
| H-65 | Review help switched on in staging, one draft made (P3-02b Verify) | 14 Dec 2026 | — |
| H-79 | Decided: (a) no shop screen; an admin ends a private offer on the shop's request | 14 Dec 2026 | — |
| H-38 (part) | Lane B's four branches merged on 13–14 Dec deleted on GitHub | 14 Dec 2026 | H-38 (older P0–P4 groups, optional) |
| H-93 | Lane B's merged and scratch branches deleted on GitHub, finished worktrees removed | 13 Dec 2026 | — (old squash-merged P0/P1 branches stay with H-38) |
| H-73 | Sentry glance for MOZREWARDS-E after a staging award (C-124) | 13 Dec 2026 | — |
| H-98 | Sentry glance + three staging screens for the P4-C close | 13 Dec 2026 | — |
| H-97 | VPS key loaded into an ssh-agent for the P4-08 staging latency run (C-312) and the P4-C host smoke | 13 Dec 2026 | H-98 (Sentry glance + staging screens) |
| H-08b | Staging storage on Cloudflare R2 (uploads + private buckets, CDN `cdn-staging.mozrewards.com`, headers rule, CORS, lifecycle, scoped keys) | 12 Dec 2026 | — (production buckets at launch; backups stay on B2: T-1, C-41) |
| H-76 | Staging Sentry issues handed over at the P3 close (J, F, H): all expected, no code fix | 10 Dec 2026 | — (F ends with H-08b) |
| H-71 | Staging part of the P3 gate (P3-14 criteria 1 staging half, 3, 8, 10): ZAP, reconciliation, rollback PASS; k6 smoke FAIL (saturated, 0 INTERNAL, claims NOT VERIFIED) | 9 Dec 2026 | — |
| H-01 | Private GitHub repo, collaborators, `gh` signed in | 8 Nov 2026 | — |
| H-02 | `.env.local` dev keys on the Windows laptop | 8 Nov 2026 | — |
| H-03 | Google OAuth dev client (localhost) | 9 Nov 2026 | — |
| H-04 | Email: Resend + Brevo on `mail.mozrewards.com`, staging keys | 13 Nov 2026 | — |
| H-05 | Neon database | removed 9 Nov 2026 (plan v5) | — |
| H-06 | Hostinger KVM 4 VPS `72.61.17.208`, deploy key | 12 Nov 2026 | — |
| H-07 | Domain `mozrewards.com` on Cloudflare | 12 Nov 2026 | — |
| H-08 | Backups bucket (on Backblaze B2; R2 couldn't be enabled) | 13 Nov 2026 | H-08b (upload buckets, P2) |
| H-09 | Gemini paid key | dropped 5 Dec 2026 (H-60) | H-63 (Anthropic key) |
| H-10 | Sentry account (free plan), dev DSN | 8 Nov 2026 | — |
| H-11 | Production VPS | merged into H-06, 9 Nov 2026 | — |
| H-16 | Reference images in `design/reference/` | 8 Nov 2026 | — |
| H-17 | Claude Code permission deny rules | 10 Nov 2026 | — |
| H-18 | GitHub CLI on both laptops | 8 Nov 2026 | — |
| H-19 | Windows: local PostgreSQL stopped, port 5432 free | 8 Nov 2026 | — |
| H-20 | Turnstile staging widget + keys | 13 Nov 2026 | production widget at launch (P5) |
| H-21 | Client: launch tier, single-host risk, renewal price (in writing) | 10 Nov 2026 | — |
| H-22 | Loyalty-rule defaults accepted | 10 Nov 2026 | — |
| H-25 | GitHub plan: Free (`GITHUB_MODE=free`) | 9 Nov 2026 | — |
| H-26 | Backup OpenPGP key pair | 12 Nov 2026 (re-saved 16 Nov) | H-26b (delete the Windows keyring copy) |
| H-27 | UptimeRobot account + phone apps | 13 Nov 2026 | H-45 (staging monitors) |
| H-28 | Google OAuth staging + production clients | 15 Nov 2026 | H-28b (branding, publish) |
| H-30 (Windows) | `gh` `user` scope on the Windows laptop | 21 Nov 2026 | H-30 (Mac) |
| H-31 | Renovate GitHub App installed | 13 Nov 2026 | H-31b (Renovate not running) |
| H-32 | `.env.local` database roles, both laptops | 10–11 Nov 2026 | — |
| H-33 | Deny rules narrowed for `.env.example` | 10 Nov 2026 | — |
| H-34 | Sentry on the free Developer plan, no card, no tokens | 21 Nov 2026 | H-51 (c) (dead wizard files on Windows) |
| H-35 | GitHub issue #1 "Scheduled CI failing" closed | 14 Nov 2026 | — |
| H-36 | Demo accounts on staging, TOTP keys | 16 Nov 2026 | — |
| H-39 | SSH for Claude (Mac 14 Nov, Windows 15 Nov) | 15 Nov 2026 | — |
| H-40 | Cloudflare origin settings for staging | 15 Nov 2026 | production equivalent in C-44/C-47 (P5-12) |
| H-41 | Staging secrets + alert emails | 15 Nov 2026 | — |
| H-42 | Backblaze B2: lifecycle, Object Lock, narrow keys; old key deleted | 15 Nov + 21 Nov 2026 | — |
| H-43 | VPS host key confirmed | 15 Nov 2026 | — |
| H-44 | Obsolete Windows secrets file deleted | 21 Nov 2026 | — |
| H-47 | Scheduled workflow re-enabled | 18 Nov 2026 | — |
| H-48 | Real staging Sentry DSN | 21–22 Nov 2026 | H-48b (confirm the probe in Sentry) |
| H-48b | Staging Sentry probe confirmed + staging releases reviewed | 30 Nov 2026 | — (findings → C-88) |
| H-49 | Molten parity approved (human sign-off) | 25 Nov 2026 | — |
| H-50 | Windows Defender exclusions | 21 Nov 2026 | — |
| H-54 | Side-by-side check of C-92/C-93/C-94 (Button coin, fluid-tabs spark, /dev/ui) against the Molten reference | 28 Nov 2026 | — |
| H-55 | Demo 2 walkthrough on staging (P0 + P1), C-49 demo half | 28 Nov 2026 | — |
| H-13 | Real-device check, round through P2-02 (recurring; stays open for later phases) | 3 Dec 2026 | H-13 (next round at the P2 close) |
| H-14 | Demo notes sent to the client, every demo so far (recurring; stays open) | 3 Dec 2026 | H-14 (next at the P2 close) |
| H-37 | Sound and haptics listen check (desktop Chrome, iPhone, Android) | 3 Dec 2026 | — |
| H-57 | Shop plan prices confirmed: Monthly £19 / month, Lifetime £299 one-time (as shown on `/join`) | 3 Dec 2026 | — |
| H-58 | Night mode setup | no longer needed, 3 Dec 2026 (PX-02 removed night mode) | — |
| H-60 | AI review help and under-18s: decided | 5 Dec 2026 | H-63 (Anthropic key) |
| H-62 | Google reviews from our dashboard: answered | 5 Dec 2026 | C-207 (P3-A close) |
| H-63 | Anthropic API key for AI review help | dropped 5 Dec 2026 (human: nothing paid) | — |
| H-64 | Which Claude model writes the drafts | dropped 5 Dec 2026 (no model) | — |
| H-96 | Sentry checked for the P2 close release (staging `97a36819` and later): no new errors | 9 Dec 2026 | — |
| H-95 | P2-16 host checks (load-test IP exemption gone, health, retention, backup heartbeats): done by lane A instead, talha.syed's VPS key, read-only | 9 Dec 2026 | — |
| H-84 | Demo 3 videos watched (P2-16 step S): OK | 9 Dec 2026 | — (human flags anything off in the demo later) |
| H-87 | `gate:phase --part local` for P2-16 (also P3-14 criterion 1 local part): PASS, live email NOT VERIFIED | 9 Dec 2026 | — (staging part with P3-14 criterion 1) |
| H-94 | WebKit Molten parity allowance decided: (a), allowances measured on CI | 9 Dec 2026 | — |
| H-92 | Merged lane B branches deleted on GitHub (parallel-main-sync, fix-slider-lift, dbg-slider-lift) | 8 Dec 2026 | — |
| H-83 | Staging load-test approach approved (talha.syed 6 Dec); Cloudflare skip rules added for the runs and both deleted after | 8 Dec 2026 | — |
| H-88 | Staging part of the phase gate (P2-16 step M), run 5 from the human's terminal | 8 Dec 2026 | — |
| H-85 | UptimeRobot phone push: down and recovered pushes on Badshah's POCO F7 | 8 Dec 2026 | P2-16 step R |
| H-86 | Sentry checked for the P2-16 release (staging `431ed639`): no new errors | 9 Dec 2026 | — |
| H-91 | `~/moz-main-B` repaired; host `moz-deploy` updated from main (P2-16 F: failed inspect prints `?`) | 8 Dec 2026 | — |
| H-80 | Leftover remote branches deleted (P2-13, P2-C close, P2-16 scratch) | 7 Dec 2026 | — |
| H-89 | Host helpers updated from main (P2-16 K + N): `moz-deploy` f20090a5…, prune units + timer | 7 Dec 2026 | — |
| H-90 | Load-test IP exemption prune self-test on the host: removed from web-1, web-2; ended off | 7 Dec 2026 | — |
| H-81 | Sentry checked for the P2-C close release (staging `604dd7c6`): no new errors | 6 Dec 2026 | — |
| H-82 | C-302 / KI-324 limiter approach: decided (a) | 6 Dec 2026 | — (lane B builds it in P2-16 step F2) |
| H-69 | Sentry checked for the P3-C close release (staging `4f169229`): no new errors | 6 Dec 2026 | — |
| H-70 | Sentry checked for the P3-D close release (staging `a4c5c7fe`): no error from this release; 3 issues from lane B's P2-16 load test explained (MOZREWARDS-G → C-209) | 7 Dec 2026 | — |

## Log

| ID | Task | Done by | Date |
| H-31b | Cause: Mend's setting for the account was **Silent mode** (it ran, but created nothing). Badshah switched Silent mode off, Automated PRs on, Require config file on, and ran a scan by hand. Checked: GitHub issue #4 "Dependency Dashboard" appeared at 23:59 IST; no PR opened (the rest waits for its Monday schedule; majors wait for approval). Mend's "Hidden Unicode characters" warning is harmless: Claude scanned every tracked file; they are email preview padding in snapshots, test inputs, our own text cleaners and notes about them. | Badshah | 16 Dec 2026 |
| H-38, H-61, H-68 | The 74 branches still on GitHub out of those named in the three rows, and the secrets `NEXT_PUBLIC_VAPID_PUBLIC_KEY_STAGING` / `_PRODUCTION`, deleted by Badshah with a list-and-confirm script Claude prepared. Checked after: 0 of them left, both secrets gone, `VAPID_PUBLIC_KEY_*` still there. Each branch's last commit is in `~/moz-deleted-branches.txt` on Badshah's laptop (WSL). | Badshah | 16 Dec 2026 |
| H-107 | Cloudflare Email Routing on for `mozrewards.com`: `security@` forwards to the project's shared Gmail (one inbox both developers can open, instead of two forwards: Cloudflare forwards an address to one destination), catch-all off. Checked from outside: 3 MX and the SPF record live on the main domain; the app's sending records on `mail.mozrewards.com` still there. Test email sent by Badshah at 23:30 IST arrived in the inbox within a minute (screenshot). | Badshah | 16 Dec 2026 |
| H-111 | Cloudflare token `moz-usage-readonly` (Account Analytics: Read, the Moz account only) and UptimeRobot's Read-only API key, each checked against its provider before saving (R2 storage usage query; `getMonitors`), stored as `CLOUDFLARE_ANALYTICS_TOKEN_PRODUCTION` and `UPTIMEROBOT_READONLY_KEY_PRODUCTION` (23:11 and 23:13 IST). Never displayed or written to disk. | Badshah | 16 Dec 2026 |
| H-103 | Buckets `moz-audit-staging` and `moz-audit-production`: lock and lifecycle rules of 760 days on all objects, one Object Read & Write token each. Staging seen in Western Europe; production's location was not seen on a screenshot. Claude's checks 22:50 IST: each key lists its own bucket (200) and is refused on the other (403); on staging a new file is accepted (200), overwrite and delete are refused (409, locked), and the key can't read the lock settings (403). Production's lock not tested by writing (a test file would stay 760 days). Four GitHub secrets set from local files, never displayed. The staging test object `h103-lock-test.txt` stays until it expires. | Badshah | 16 Dec 2026 |
| H-46 | Rule `moz-shop-lookup` live (Badshah's screenshot). Claude's test from outside, staging, 22:18 IST: 80 requests to `/s/…` in 1.5 s → 58 passed to the site, 22 answered 429 by Cloudflare (error 1015); other pages not blocked; `/s/` open again 15 s later. | Badshah | 16 Dec 2026 |
| H-109 | Secret Protection and Push protection on in GitHub, seen in Badshah's screenshot of the settings page (16 Dec, about 22:00 IST). Not confirmed with `gh api`: lane B's login isn't a repo admin, so the settings and the alert list are hidden from it. Alert page, Badshah's second screenshot (about 22:08): "No secrets found", 0 open, 0 closed; taken minutes after switching on, so the scan of older commits may not have finished. | Badshah | 16 Dec 2026 |
| H-124 | Signed staging app (`com.mozrewards.app.staging` 1.0.0) checked on talha.syed's Poco F7 (HyperOS) and Badshah's vivo V17 Pro (Android 12). Reported by Badshah, 13:46 IST: "done, all fine on both phones". No screenshots sent and the Poco's Android version not given. | Badshah | 16 Dec 2026 |
| H-123 | Badshah installed the command-line tools 19.0 in `~/android-sdk` (WSL) and accepted the SDK licence; Claude built `com.mozrewards.app.staging` 1.0.0 unsigned from `036bf2b2` (first compile, no errors; minSdk 28, target 36); Badshah signed the APK in an own terminal. Claude checked at 08:53 IST: v3 signature valid, certificate = the H-122 fingerprint, aligned (APK SHA-256 `69dbcb9f…77c4`). `twa.ts check staging` still to run after the fingerprint deploys. The `.aab` isn't signed (needed for Play only). | Badshah | 16 Dec 2026 |
| H-122 | Java 17 (`openjdk-17-jdk-headless`) installed in WSL; upload key created with `keytool` in Badshah's own terminal (`twa/moz-rewards-upload.keystore`, alias `upload`, RSA 4096, git-ignored). Badshah confirmed at 08:35 IST that the password and a copy of the file are in the password manager; Claude never saw the password. Public SHA-256 `23:28:B6:CF:73:C1:3C:7C:94:FB:E7:CC:0C:70:A0:2E:5D:17:4D:05:A1:B3:CB:11:42:D9:FC:40:1B:7B:1F:CD`, set for staging on `wip/P5-A-close`. | Badshah | 16 Dec 2026 |
| H-121 | P5-02 signed in on staging (release `e5745669`), desktop Chrome: the app installs and opens on the Wallet; offline it shows the member card and the saved Wallet; after sign-out, offline shows neither. Reported by Badshah, 08:25 IST: "all three fine" (Claude can't sign in there). | Badshah | 16 Dec 2026 |
| H-120 | Marked done by talha.syed (14 Dec 2026) for lane B's laptop. Lane A (Mac) could not check the file; lane B's Claude is asked to confirm it with `curl -u` (401 → 200, nothing printed) and then run its held staging checks (SIGNALS 2026-12-14 13:25). **Confirmed by lane B's Claude 14 Dec 14:10 IST:** `/legal/game-rules`, `/terms`, `/privacy`, `/join` 401 without → 200 with; `/game` 307 to sign-in. | Badshah (file) / talha.syed (closed) | 14 Dec 2026 |
| H-100 | Closed by talha.syed (14 Dec 2026): approval was given ("either generate them, do whichever is free, easy and less token consuming"), so nothing is left for a human. Claude fetches free Pexels photos (or generates them if the download is refused again) under C-224 (P5-14) or as an idle item. | talha.syed (approval) | 14 Dec 2026 |
| H-13 | Closed by talha.syed (14 Dec 2026). Last round: every listed check on a real Android phone and iPhone against staging, 13 Dec (Badshah), H-72 steps 2 and 4 on 14 Dec (talha.syed). The P5-14 round (the P4 demo rides on it, C-224) is part of `/phase-complete`. | Badshah + talha.syed | 14 Dec 2026 |
| H-14 | Closed by talha.syed (14 Dec 2026). Last round: Demo 3 (P2) and Demo 4 (P3) notes handed over 13 Dec (Badshah), no client reply recorded (human's choice). P5-14's notes are part of `/phase-complete` (C-224). | Badshah | 14 Dec 2026 |
| H-26b | Closed by talha.syed (14 Dec 2026; optional task). No record that `gpg -K` was checked on the Windows laptop; the password-manager copy stays the one that restores use (H-26). | talha.syed (closed) | 14 Dec 2026 |
| H-45 | Monitors (26 Nov, Syed), push on all 4 monitors (1 Dec), Talha's email and phone app as alert contacts (confirmed 14 Dec). The phone-alert test (c), where Claude briefly stops the staging web container, was not run: the human marked the task done on 14 Dec 2026 ("consider H-45 as done; if any problems, I will ping you"). | Syed + talha.syed | 14 Dec 2026 |
| H-79 | Decision (a), talha.syed (14 Dec 2026): a shop can't end a sent private offer early; an admin ends one on the shop's request from Admin → Moderation → Live offers ("Remove", with a reason). No new shop screen. Recorded in DECISIONS (14 Dec) and RUNBOOK §46. | talha.syed (decision) + Claude (lane A) | 14 Dec 2026 |
| H-65 | talha.syed confirmed (14 Dec 2026) that review help is on in staging (admin owner, Content settings) and a customer draft came back ("Help me write it"). Production stays off until launch. | talha.syed | 14 Dec 2026 |
| H-67 | Closed by H-72 steps 2 and 4 (installed app + real push on Android and iPhone), as H-72's text says. | talha.syed | 14 Dec 2026 |
| H-72 | Steps 1, 3 and 5 passed 13 Dec (Badshah, real Android and iPhone on staging); steps 2 and 4 (installed app, real push notice) passed, confirmed by talha.syed 14 Dec 2026, after staging became installable (fu-B-pwa-staging, 13 Dec 23:20 IST). Claude did not see screenshots; the human's word is the record. | Badshah (1, 3, 5) + talha.syed (2, 4) | 14 Dec 2026 |
| H-38 (part) | Badshah (14 Dec ~08:45 IST) ran `git push origin --delete wip/fix-main-1213 wip/P5-05 wip/fu-B-idle4 wip/fu-B-pwa-staging` + `git fetch --prune`. Claude checked first that all four were fully in main (`git merge-base --is-ancestor`) and afterwards that none is on origin (`git ls-remote --exit-code` → gone ×4); 169 older `wip/*` remain under H-38 (optional). | Badshah | 14 Dec 2026 |
| H-93 | Badshah (13 Dec ~20:50 IST) ran Claude's commands from `~/moz-main-B`: `git push origin --delete` for 53 lane B branches fully in main (`git rev-list --count origin/main..<b>` = 0) and 12 `wip/dbg-*` scratch branches; `git worktree remove` for `../moz-{P4-09,P4-C-close,dbg-B-ann,fix-seed-reset,fu-B-p408,fu-B-p4c,fu-B-steward}` (each had a clean tree) + `git worktree prune`. Claude checked after `fetch --prune`: lane B's remaining remote branches are only `wip/P0-08`, `P0-12`, `P0-C-close`, `P1-07`, `P1-09`, `P1-A-close`, `PD-01`, `e2e-timing` (squash-merged, H-38) and the active `wip/fu-B-idle4`; 4 worktrees left. | Badshah + Claude (lane B) | 13 Dec 2026 |
| H-73 | Badshah (13 Dec ~20:15 IST), after today's staging awards (H-72 step 5, staff approvals ~19:00–19:30 IST): Sentry staging, 24 h, `is:unresolved` → no issues, so MOZREWARDS-E (KI-111) did not regress. C-124's close stands; FOLLOWUPS #133 closed. | Badshah + Claude (lane B) | 13 Dec 2026 |
| H-98 | Badshah (13 Dec ~18:10 IST): Sentry staging, last 24 h, unresolved → no issues (the All Envs view's "storage is not configured" worker issues Q/R and older are the pre-H-08b class, last seen before the P4-C window); `/admin/content`, `/admin/broadcasts`, shop `/dashboard` on staging "screens fine". Claude: triage (no code change), evidence `docs/evidence/P4-C-close.md`, P4-C close ticked. | Badshah + Claude (lane B) | 13 Dec 2026 |
| H-97 | Badshah started an ssh-agent at `~/.ssh/moz-agent.sock` and loaded the VPS admin key (13 Dec ~08:40 IST). Claude, with it: P4-C host smoke PASS (08:45); demo reset `moz-seed-reset` 12:10 + 14:35 (`seed-reset staging: done`, after KI-357's fix 0136); C-312 run 1 FAIL p95 78.6 s → cause KI-358 fixed (merge `43325fb1`) → run 2 on `fdf9e1ff` 14:36 IST: 20/20, p50 3.4 s, **p95 4.1 s PASS**. Sentry glance + staging screens not yet done → H-98. | Badshah + Claude (lane B) | 13 Dec 2026 |
| H-76 | The human pasted 3 staging issues (talha.syed, 10 Dec ~13:36 IST), all release `39a0cf03`, 9 Dec 18:29–18:46 UTC = the H-71 load run. Claude's triage: **MOZREWARDS-J** (warning, `requests.approve`, sqlstate 55P03 lock wait): C-209's busy answer, reported by design (`src/server/observability/busy.ts`, one warning per shop per 5 min) — expected under load. **MOZREWARDS-H** (warning, "Load-test IP exemption active"): the boot-time notice of `src/server/security/load-test-boot.ts` while H-83's exemption was on (until 00:25 UTC) — expected. **MOZREWARDS-F** (error, worker `pdf:receipt`, "Private storage is not configured"): staging has no private bucket yet (H-08b; C-100 → P4-10), so every receipt PDF job fails there; correct to report (production must have storage). Ends when H-08b lands; recurs on each staging award until then. No code change. MOZREWARDS-E was not among them (H-73 stays open). Suggested: resolve J and H in Sentry; leave F until H-08b. | talha.syed + Claude | 10 Dec 2026 |
| H-08b | The human made the two R2 buckets, CORS, lifecycle rule, custom domain, Transform Rule and two bucket-scoped tokens, and wrote `~/moz-r2-staging.env`; Claude set the 5 `S3_*_STAGING` secrets from it unseen, probed the keys (own bucket read/write OK, other bucket 403), checked the CDN headers, wired deploy-env (`fix-qa-1212-storage`, merge `3d9e9e7b`), Deploy 48974101346 green; seeded banners `ready` and served as image/avif by the CDN; the human retested posters, table tent, NFC batch, export, invoice, receipt and a bannered offer: all working; 0 storage errors after the restart; the file deleted | talha.syed + Claude | 12 Dec 2026 |
| H-96 | The human (talha.syed, in lane A's session) told Claude "no new errors in Sentry" (SIGNALS 16:45 IST, 9 Dec), after the fu-B-p2c app code reached staging (release `97a36819`, Deploy 06:56 UTC; then `701d7f7e`, Deploy 48278166957 green, no app code added). MOZREWARDS-E (C-124) wasn't named in the answer: its FOLLOWUPS glance moves to the P3 close. Original row: Sentry, no new errors for the P2 close release (as H-86). | talha.syed | 9 Dec 2026 |
| H-95 | **Done by lane A instead** (talha.syed's VPS key, read-only, 9 Dec 14:08 IST; Badshah's key never loaded, human 9 Dec). SIGNALS 14:08: `/etc/moz/staging/env/load-test.env` absent, `LOAD_TEST_IP=` count 0 on web-1 and web-2 (T-30/C-303); `/api/health/live`, `/ready`, `/worker` 200, caddy, worker, web-1, web-2, both redis, postgres Up; `sweep:retention` heartbeat 07:01 UTC (inside 26 h). SIGNALS 15:26 (query 09:56 UTC): `backup:dump`/`key-expiry`/`storage` 02:30 UTC, `backup:base` 6 Dec 03:30, `backup:restore-drill` 1 Dec 02:30, no `backup:*-failed` row, `ops_snapshot` backups every `*FailedAt` null; Claude judged them inside every health.backup window (C-35, C-48 closed). Nothing changed on the host. Original row: load your VPS admin key into Claude's agent for the P2-16 host checks. | talha.syed (lane A Claude) | 9 Dec 2026 |
| H-94 | The human answered "a" (9 Dec, ~07:15 IST): WebKit parity allowances measured on CI with a DECISIONS line, not masking the photos (b) or reference colours (c). Claude made the change on `wip/parity-webkit-allow` (`6f003cc9`; wallet stack 6%, shop 2.4% frames check only; DECISIONS 9 Dec "H-94") and proves it with spec-repeat on CI WebKit. | Badshah (human) | 9 Dec 2026 |
| H-86 | The human (talha.syed) checked Sentry and told Claude "no new errors in sentry" (9 Dec, ~10:00 IST). Staging then ran `431ed639` (Deploy run green 03:08 UTC), which carries all P2-16 code so far. Asked before step S, so if S deploys a newer release, Claude asks again only if that release adds app code. Original row: **Sentry: no new errors for the P2-16 release** (as H-81): when Claude says the release is on staging, open Sentry and tell Claude "no new errors" or what you see. | talha.syed (human) | 9 Dec 2026 |
| H-85 | Test 1 (12:18 IST) reached UptimeRobot but no push. The human found push already ticked for the POCO F7 on the monitors, then on the phone set UptimeRobot autostart on, battery saver "No restrictions", all notifications allowed, and locked the app in recents (HyperOS stops background apps). Re-test: staging frozen (`a9c7af9`), host timer `moz-h85-restart` scheduled first, web stopped 21:49:42 IST (live/ready/worker 503 from outside), restarted 21:55:43 by the timer (both web healthy; 200 ×3 at 21:57:43), staging opened (`4638032`). The human got the down push and the recovered push. | Badshah | 8 Dec 2026 |
| H-92 | The human ran `git -C ~/moz-reward push origin --delete wip/parallel-main-sync wip/fix-slider-lift wip/dbg-slider-lift`: all three `[deleted]`; Claude checked `git ls-remote` finds none. | Badshah | 8 Dec 2026 |
| H-83 | Approved by talha.syed (6 Dec). For H-88 run 5 the human added the skip rule `moz load test 2026-12-08` (staging host + 175.101.33.4; custom, rate limiting, managed, Super Bot Fight Mode and the legacy features skipped; Bot Fight Mode off zone-wide, unchanged); after the run deleted it and the leftover `P2-16 load test (remove today)` from 7 Dec (same IP): custom rules 0/5 (human, 8 Dec ~10:55 IST). Step N not run (human's rule), so no further skip rule is needed. | Badshah | 8 Dec 2026 |
| H-88 | Run 5 (8 Dec, 09:38–09:56 IST) from `~/moz-main-B` at `9eec6a9f`: `--cleanup-only` first (seed removed, exemption off, limit back after 61 lookups), then `--load-test-ip --load-seed` with a Cloudflare skip rule for 175.101.33.4 on staging (custom, rate limiting, managed, Super Bot Fight Mode, UA blocking, browser integrity and the rest skipped; Bot Fight Mode off zone-wide). Result: ZAP PASS, reconciliation PASS (CLI + System page), rollback rehearsal PASS (N-1 `c6cab66` 298 s, N `9eec6a9` 258 s, smoke passed); k6 smoke FAIL on a saturated staging (actions p95 39 s, errors 2.56%, 95.75% checks; 48 × approve INTERNAL = C-209). Cleanup clean. | Badshah | 8 Dec 2026 |
| H-91 | The human ran `git -C ~/moz-main-B restore --staged --worktree . && git -C ~/moz-main-B pull` (Claude checked: clean at `c99d9009`), `kill -KILL 198377 285194` (both suspended wrappers "Killed"), then `harden.sh` from `~/moz-main-B`: `harden: 2 changes` (moz-deploy; 6 packages upgraded by the apt step), 0.0.0.0:443 listening. Host `moz-deploy` sha256 `5f1bf4bd23ef6e3b…` = main's `infra/host/moz-deploy` (Claude checked). | Badshah | 8 Dec 2026 |
| H-70 | The human checked Sentry (environment `staging`) at `/resume` on 7 Dec (21:30 IST) and pasted three New issues, all last seen before release `a4c5c7fe` was deployed (~21:00 IST): **MOZREWARDS-G** (2 events, ~15:30 IST) the receipt-counter upsert in `approveRequest` cancelled by the web's 5 s `statement_timeout` during lane B's step M k6 smoke (every smoke approval hits the one scan shop's counter row on a starved web, KI-337) → C-209 to P2-16; **MOZREWARDS-F** (1, ~15:30) the worker's receipt PDF job "Private storage is not configured", expected until H-08b (DECISIONS 26 Nov "receipt PDFs"); **MOZREWARDS-H** (2 warnings, ~19:30) "Load-test IP exemption active", P2-16 N's deliberate boot notice (T-30), no event since the 21:00 deploy. None from the P3-D release; PHASES ticked the same commit. | talha.syed (human) | 7 Dec 2026 |
| H-89 | The human ran `harden.sh` from `~/moz-main-B` at main `e6607f26`+N (`ea688227`): `harden: 4 changes` (moz-deploy, the two `moz-load-test-prune` units, `moz-load-test-prune.timer` enabled and started); 0.0.0.0:443 listening. Host `moz-deploy` sha256 `f20090a5ccde1523…` = main's (Claude compared). Two earlier runs the same day came from a pre-K tree (one from a half-pulled `~/moz-reward`); checked then = main's. | Badshah (human) | 7 Dec 2026 |
| H-90 | The human wrote a 10-minute `load-test.env` and started `moz-load-test-prune`: journal "load-test IP exemption expired: removed from web-1, web-2", unit finished, `docker inspect` count of `LOAD_TEST_IP=` on web-1 = 0. The IP value was left as the literal placeholder, so only the prune/restart path is proven here; the set path (`moz-deploy load-test-ip staging <ip>`) runs first in the H-88 re-run's wrapper. | Badshah (human) | 7 Dec 2026 |
| H-80 | The human deleted the 10 leftover lane B remote branches in WSL (`git push origin --delete …`: `wip/P2-13-f2`, `wip/dbg-P2-13-1`, `wip/P2-C-close`, `wip/P2-C-close-flake`, `wip/dbg-P2-C-J2`, `wip/dbg-P2-16-1/-2/-3`, then `wip/dbg-P2-16-cel` and `wip/dbg-P2-16-scan`, which the original command had left out). Claude checked with `git fetch --prune` + `git branch -r`: none left. Same session: the stale `../moz-main-B` index was reset by the human (`git reset --hard HEAD`), now clean at origin/main. | Badshah (human) | 7 Dec 2026 |
| H-69 | The human checked Sentry (environment `staging`, release `4f169229`, deployed 6 Dec ~13:05 UTC) after the P3-C close staging smoke had passed and told Claude at `/resume` on 6 Dec: "No new errors". The last open item of the P3-C close; PHASES ticked the same commit. H-67 (real-device push) was carried to P3-14 as C-208 on the human's word. | talha.syed (human) | 6 Dec 2026 |
| H-82 | Decided by the human on 6 Dec (~11:00 IST, in lane A's session): "H-82: a" — option (a), the recommended one and the security reviewer's view: the limiter's 750 ms deadline uses its own timer and a Redis reply that has already arrived wins; 750 ms and fail-closed stay. Lane B's part (P2-16 step F2): test first, build, lift the KI-324 quarantine (C-302). | talha.syed (human) | 6 Dec 2026 |
| H-81 | The human checked Sentry (Issues, environment `staging`, the P2-C close release, last 24 h) for staging release `604dd7c6` after the smoke had passed, and told Claude "Sentry clean" (6 Dec, ~00:55 IST): no new errors. The last open item of the P2-C close; PHASES ticked the same commit. | Badshah (human) | 6 Dec 2026 |
| H-62 | Answered by the human at `/resume` on 5 Dec, differently from the question asked: the customer gives the rating and words in our app, and "Post on Google" should carry the same values to Google, leaving one button there. Claude checked: Google's review link accepts only the place id; no supported way exists to pre-set stars or text (DECISIONS 2026-12-05 "H-62"). Built as close as Google allows: words copied, the sheet names the stars to tap (C-207). Shop replies to Google reviews from the dashboard were not asked for: not built. | talha.syed (human) | 5 Dec 2026 |
| H-63 | **Dropped** by the human on 5 Dec: "I'm not paying anything; if we can't get it free, build something basic." Anthropic's API has no free tier (credits are bought before the first call), and free external AI tiers were not taken up (each needs a terms check for a 13+ app, several may use the text sent, and they can be cut). Review help becomes a built-in draft writer on our own server, no key (DECISIONS 2026-12-05 "H-63/H-64"; P3-02b rewritten). | talha.syed (human) | 5 Dec 2026 |
| H-64 | **Dropped** with H-63 ("you can decide, I'm not paying"): no external model, so no model to choose. | talha.syed (human) | 5 Dec 2026 |
| H-60 | Decided by the human at `/resume` on 5 Dec: "I want the functionality, under the rules and Google's terms; do what you want and make it on." Claude checked both Google routes (Gemini API terms, effective 23 Mar 2026; Google Cloud Service Specific Terms §20(d)): neither allows an app likely to be used by under-18s, so Gemini is out; AI help moves to Anthropic Claude, whose terms allow it with safeguards (DECISIONS 2026-12-05 "H-60"). H-09 (Gemini key) dropped; H-63 (Anthropic key) opened. | talha.syed (human) | 5 Dec 2026 |
| H-09 | Gemini paid key: **no longer needed** (H-60, 5 Dec): replaced by H-63. | — | 5 Dec 2026 |
| H-58 | Night mode setup: **no longer needed** — PX-02 (3 Dec, human-approved) removed night mode; autopilot is the overnight mode. The Mac part had been done (folder trusted); the WSL part was never needed. Keeping the WSL laptop awake for autopilot gets a new task in lane B's H- range. | Claude (PX-02) | 3 Dec 2026 |
| H-57 | Plan prices: the human confirmed at `/resume` on 3 Dec the prices `/join` shows (Monthly £19 / month, Lifetime £299 one-time, `PLANS` in `src/lib/registration-fields.ts`); no code change. VAT inclusion wasn't stated. | talha.syed (human) | 3 Dec 2026 |
| H-37 | Sound and haptics listen check on desktop Chrome, an iPhone (Safari) and an Android phone (Chrome), per the steps below: the human confirmed it done at `/resume` on 3 Dec, nothing reported as wrong. | talha.syed (human) | 3 Dec 2026 |
| H-14 | Demo notes: the human confirmed at `/resume` on 3 Dec that the demo notes so far were sent to the client. Recurring: the row stays open for the P2 close. | talha.syed (human) | 3 Dec 2026 |
| H-13 | Real-device round: the human confirmed at `/resume` on 3 Dec every check listed so far on a real iPhone and Android phone: PD-B member card tilt and idle sway, Safari 3D flip, slider touch drag; PD-C floating dock; P2-02 iPhone Safari staff scan through the jsQR path (the real-device half of C-114; its WebKit E2E stays quarantined). No findings reported. Recurring: the row stays open. | talha.syed (human) | 3 Dec 2026 |
| H-48b | Staging Sentry: the probe issue MOZREWARDS-B (environment staging, event `bdc54839…`) found and resolved by the human; staging unresolved list over 30 days reviewed with Claude (screenshots): MOZREWARDS-D "Cannot find module '#standard-fonts/Helvetica'" in `/app/cli/worker.mjs` (7, ~27 Nov), MOZREWARDS-E "the worker process has no \"auth\" database pool" `dbAs(worker)` (7, ~27 Nov), MOZREWARDS-C BetterAuthError "State mismatch: verification not found" (1). D and E are worker bugs to fix (C-88); C → FOLLOWUPS. | Syedbadeshah76 (human) + Claude | 30 Nov 2026 |
| H-55 | Demo 2 walkthrough (P0 + P1) on staging, after the 27 Nov 16:31 UTC `seed-reset` (release `36ac629`): the human confirmed it done at `/resume` on 28 Nov, no findings reported. Closes C-49 (demo half). | talha.syed (human) | 28 Nov 2026 |
| H-54 | Side-by-side of C-92 (Button coin), C-93 (fluid-tabs spark, every variant and direction) and C-94 (/dev/ui components and states) on staging against `design/reference/molten/index.html`: the human confirmed OK at `/resume` on 28 Nov. Closes C-92, C-93, C-94. | talha.syed (human) | 28 Nov 2026 |
|---|---|---|---|
| H-71 | Badshah ran `OUT=.artifacts/P3-14/gate-staging VPS_SSH_USER=badeshah bash scripts/gate-staging-run.sh --load-test-ip --load-seed` from `~/moz-main-B` (9 Dec, ~23:55–00:20 IST, staging frozen by lane B 22:36–00:21; `moz_admin` key via `ssh-agent`; demo admin cookie via `cli/demo-credentials.mjs` on the host; Cloudflare skip rule for 175.101.33.4, Bot Fight Mode off). Result: ZAP PASS (FAIL-NEW 0, WARN-NEW 10: Permissions-Policy ×12, Spectre isolation ×10, ZAP out of date), reconciliation PASS (CLI 50,013 memberships 0 issues; System page 0), rollback PASS (N-1 `ad22e69` 405 s, N `39a0cf0` 383 s, smoke passed), k6 smoke FAIL (indicative: 3,563 requests at 9.6/s of ~30 offered, failed 2.30%; 503/502 and request timeouts under saturation, 7 × approve `UNAVAILABLE` = C-209's busy answer, **0 INTERNAL**; queue lag 0 s; `k6-claims` ok 0 → claims NOT VERIFIED; **corrected 10 Dec 06:50:** the cause was the k6 script parsing no offer ids from `/offers/saved` (KI-236, fixed by lane A on `wip/P3-14-L`), not saturation; local medium-load claims pass clean, lane A). Load offers seed PASS 500/500; cleanup clean (seed removed, exemption off, 429 back after 61 lookups). Claude: `pnpm test:live` storage PASS, primary + fallback email skipped (no keys) → NOT VERIFIED. Reports on Badshah's laptop `~/moz-main-B/.artifacts/P3-14/gate-staging/`. Skip rule deletion asked of the human. | Badshah | 9 Dec 2026 |
| H-84 | The human (talha.syed) watched the 23 Demo 3 videos lane B recorded (local production build of main `785f6781`, `Demo3` folder sent by Badshah; SIGNALS 11:55) and said (9 Dec, ~12:46 IST): "I have watched videos, it's okay; if I feel something is off in the demo I'll flag it." | talha.syed | 9 Dec 2026 |
| H-87 | Taken over by lane A (human 8 Dec 21:50 IST) and run by Claude on the Mac, not the human: local gate on main `f42767d1` (check, int 6017/6017, build, bundle, coverage, @fps, @visual + mutation after `wip/H-87-fix`), Lighthouse under the human ceilings after the JS trim (`acbe6e88`), every-spec CI run 48188243421 green on `a14a2cfa`. Verdict PASS, live email NOT VERIFIED (no keys): `docs/evidence/H-87-verdict.md`. | Claude (lane A) | 9 Dec 2026 |
| H-49 | Molten parity sign-off: the human checked `/dev/ui` ("perfect, no issues whatsoever") and `/dev/motion` (motion "perfect"); `/dev/motion` shows the animations on plain placeholder controls, which is expected for the motion lab (the real Molten components are on `/dev/ui` and in the app, seen in demo 1), so not a finding. Approved. Set available in `.artifacts/parity-set/` (parity `PARITY_SET=1` 186/0, Chromium + WebKit, C-84). Closes C-85. | human (talha.syed) | 25 Nov 2026 |
| H-48 | Staging Sentry DSN: `SENTRY_DSN_STAGING` = the real DSN (ingest.de, project `4512396703694928`), set 13:49 UTC by Claude from the DSN shown on the Client Keys page (the earlier clipboard runs most likely stored the command text, as on 12 Nov). Claude part done 22 Nov (talha.syed, Mac, `talha@`): DSN URL-shaped (length 95) in web-1, web-2, worker; probe event `bdc54839dbbb40f3924fc1b968cc5ce8` accepted (HTTP 200) → human confirmation H-48b | Syedbadeshah76 + Claude | 21 Nov 2026 |
| H-34 | Sentry closed: Subscription = **Developer**, no payment method on file (the Business trial ends 22 Nov by itself; the checkout page was left without confirming); Organization and Personal auth token lists both empty (the 11 Nov wizard token is gone). The local `.env.sentry-build-plugin` (git-ignored, dead token) may be deleted | Syedbadeshah76 | 21 Nov 2026 |
| H-42 (old key) | `moz-backups` deleted in the Backblaze dashboard. Re-run of the read-only key check (run `43697242708`) before and after: staging + production host keys authorize OK, bucket-only, prefixed, `listFiles,writeFiles`. **Note:** the dashboard lists only `moz-backups`, not the three CLI-made keys, although they work | Syedbadeshah76 + Claude (check) | 21 Nov 2026 |
| H-50 | Windows Defender exclusions `.next`, `.next-e2e`, `.artifacts`, `test-results` (admin PowerShell; listed by `(Get-MpPreference).ExclusionPath`). Claude: compare the next gate's build/E2E step times in `.artifacts/gate/` | Syedbadeshah76 | 21 Nov 2026 |
| H-44 | Obsolete `C:\Users\DELL\moz-secrets-staging-2026-11-13.env` deleted (Claude checked: gone) | Syedbadeshah76 | 21 Nov 2026 |
| H-30 (Windows) | `gh` on the Windows laptop has the `user` scope (Claude checked `gh auth status`) | Syedbadeshah76 | 21 Nov 2026 |
| H-47 | Scheduled workflow: human chose **re-enable**; Claude ran `gh workflow enable scheduled.yml` (state `active`) | Human decision, Claude ran it | 18 Nov 2026 |
| H-36 | Demo accounts: shared inbox + `DEMO_EMAIL_BASE_STAGING` (12/15 Nov); `demo:credentials` run on staging, output in the password manager, six TOTP keys in Google Authenticator (DEMO_GUIDE Part 1) | Human | 16 Nov 2026 |
| H-43 | VPS host key confirmed independently: the Windows laptop's known_hosts (from the 12 Nov setup) holds ED25519 `SHA256:cufEaKzIwDX5dUJqtLL8wdluH2IKPzmUw5fnTm8/PqI`, ECDSA `…v7WRKFd7…` and RSA `…WDrsbNIB…`, matching the Mac and GitHub-runner readings (`ssh-keygen -F 72.61.17.208 -l`) | Claude (Windows) | 15 Nov 2026 |
| H-39 (Windows) | ssh-agent set to Automatic and started (admin PowerShell), `ssh-add` of `id_ed25519` (`syed-laptop`) by the human; Claude checked `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@72.61.17.208` with Windows OpenSSH (Ubuntu 24.04.5, no Docker, ufw inactive, no admin users yet) | Syedbadeshah76 + Claude | 15 Nov 2026 |
| H-28 | Google OAuth clients: **staging** (origin `https://staging.mozrewards.com`, redirect `https://staging.mozrewards.com/api/auth/callback/google`: screenshot seen by Claude 15 Nov, matches the app's Better Auth route `/api/auth` + `/callback/google`); **production** client created and `GOOGLE_CLIENT_ID_PRODUCTION` / `GOOGLE_CLIENT_SECRET_PRODUCTION` set (Claude saw both in `gh secret list`, 09:53 UTC; its origin/redirect URIs reported by the human, not seen). Branding/publish → H-28b | Syedbadeshah76 (human) + Claude (check) | 15 Nov 2026 |
| H-42 (main part) | B2 bucket `mozrewards-backups-dfd829`: lifecycle `production/` 34+1 d, `staging/` 7+1 d (human); Object Lock on (human) + default retention **Governance 35 days** (Claude, b2 CLI). Keys replaced by Claude with b2 CLI 5.0.3 (temporary 1-hour admin key, deleted after; CLI signed out): `moz-backups-staging` / `-production` = bucket-only, prefix `staging/` / `production/`, `listFiles,writeFiles` → GitHub `B2_BACKUP_KEY_ID_<ENV>`/`B2_BACKUP_KEY_<ENV>`; `moz-backups-restore` = bucket-only `listFiles,readFiles` (password manager only). Verified by a read-only v4 authorize from GitHub (run `43697242708`). The dashboard's "Write Only" type includes deleteFiles + bypassGovernance: never use it for host keys | human + Claude | 15 Nov 2026 |
| H-41 | Staging secrets, option (a) from the Mac: Claude deleted the 7 generated `_STAGING` secrets of 13 Nov (never deployed) and re-ran `deploy-secrets.mjs staging` (7 set; file `~/moz-secrets-staging-2026-11-15.env`); the human copied it into the password manager ("Moz Rewards staging secrets") and deleted it (Claude checked: gone). `ALERT_EMAILS_STAGING` = the shared inbox both developers read (set 08:17). The Windows file is obsolete (H-44) | human (talha.syed) + Claude | 15 Nov 2026 |
| H-40 | Cloudflare origin settings for staging. Claude checked 15 Nov: `staging` resolves only to Cloudflare IPs (proxied), HTTPS answers 522 (origin firewalled; expected before deploy), HTTP 301 to HTTPS; both secrets set 07:32. A throwaway workflow (`wip/h40-check`, metadata only) proved the cert is a Cloudflare Origin CA ECC cert, SAN only `staging.mozrewards.com`, valid to 11 Nov 2041, and the key (P-256) matches it; the key has CRLF line endings (deploy strips `\r`). SSL mode Full (strict) and Authenticated Origin Pulls: NOT VERIFIED from outside (no API token); proven in C1b by the deploy smoke and the direct-IP test | human (talha.syed) + Claude (check) | 15 Nov 2026 |
| H-39 | SSH for Claude: Mac key (`SHA256:Yy6a5c4m…`) loaded into the macOS agent + Keychain (`~/.ssh/config` UseKeychain/AddKeysToAgent written by Claude); `ssh root@72.61.17.208` from the Mac verified (Ubuntu 24.04.5, 15 GB RAM, 192 GB free, Docker not yet installed). The Windows laptop needs the same one-time `ssh-add` (old H-39 steps 1–2, PowerShell) only before it does VPS work | human (talha.syed) + Claude | 14 Nov 2026 |
| H-35 | Closed GitHub issue #1 "Scheduled CI failing" (last scheduled run 13 Nov green) | Claude (gh, 14 Nov audit) | 14 Nov 2026 |
| H-04 | Email: Resend (region **Ireland eu-west-1**, verified; first attempt was Tokyo, deleted and redone) + Brevo (domain authenticated, sender `Moz Rewards <hello@mail.mozrewards.com>` verified, phone verified) on `mail.mozrewards.com`; one DMARC (`p=none`, Brevo rua); `EMAIL_API_KEY_STAGING` (Resend, sending-only, domain-scoped) + `EMAIL_FALLBACK_API_KEY_STAGING` set. Claude checked the public DNS (rsend-euw1, DKIM, single DMARC). Left for Claude in P0-15: non-secret settings (provider, fallback, EMAIL_FROM), Brevo authorised IPs if on, `pnpm test:live` on staging | human + Claude (DNS check) | 13 Nov 2026 |
| H-27 | UptimeRobot free account; app on both phones; both emails as alert contacts. Monitors (staging `/api/health/ready`, `/api/health/worker`, keyword) are added in P0-15 after the first staging deploy | human (confirmed to Claude) | 13 Nov 2026 |
| H-20 | Turnstile staging widget `Moz Rewards staging` (hostname `staging.mozrewards.com`, Managed); `TURNSTILE_SECRET_KEY_STAGING` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY_STAGING` set (both seen in `gh secret list`, 12 Nov 20:23 and 20:28 UTC). Production gets its own widget at launch | talha.syed | 13 Nov 2026 |
| H-31 | Renovate GitHub App installed on `moz-reward` (human's word; Claude can't read app installations, and no Renovate issue or PR had appeared yet at 02:08 IST: check at the P0-E close) | talha.syed | 13 Nov 2026 |
| H-08 | Backups bucket on **Backblaze B2** (R2 couldn't be enabled): `mozrewards-backups-dfd829`, EU Central, endpoint `s3.eu-central-003.backblazeb2.com`, private, encryption on, Object Lock off; key `moz-backups` (that bucket only, read/write) in the password manager note "Moz Rewards backups B2". Lifecycle "keep only the last version" and $0 caps: reported by the human, not seen by Claude. Key first exercised by the P0-15 backup upload | Syedbadeshah76 | 13 Nov 2026 |
| H-26 | Backup OpenPGP key (RSA 4096, encrypt, no expiry), fingerprint `1D1D1BF1F6FDA0F2EDA8FAA0D356B5CAA21C0F58`, generated with Gpg4win on the Windows laptop. Private key + passphrase + revocation certificate in the shared password manager ("Moz Rewards backup key"); public key committed as `infra/backup/moz-backup-public.asc`; encrypt/decrypt round trip OK. The private key also stays in the Windows laptop's GnuPG keyring until the first P0-15 decrypt-and-restore from the password-manager copy passes, then it is deleted there (PROGRESS follow-up). **16 Nov:** the private key was found missing from the password manager; Claude exported it from the Gpg4win keyring to the clipboard (never displayed) and the human saved key + passphrase + revocation certificate in "Moz Rewards backup key"; both staging `backup:verify` runs passed from that copy. Keyring copy deletion awaits the human's OK | Syedbadeshah76 (Claude ran the commands) | 12 Nov 2026 |
| H-06 | Hostinger KVM 4 (UK, Ubuntu 24.04), IP **72.61.17.208**; both developers' SSH keys added in hPanel, root key login tested; deploy key `~/.ssh/moz_deploy` on the VPS (key login tested) and in GitHub secret `DEPLOY_SSH_KEY` (+ password manager). Hardening script is Claude's (P0-15) | Syedbadeshah76 | 12 Nov 2026 |
| H-07 | Domain **mozrewards.com** on Cloudflare (zone active, DNS empty; both developers share one Cloudflare login, so no member invite; 2FA recovery in the shared password manager). Staging host `staging.mozrewards.com` | Syedbadeshah76 | 12 Nov 2026 |
| H-32 | `.env.local` DB role lines on both laptops (Windows confirmed by the human 11 Nov; verified by Claude on Windows 12 Nov 2026: `pnpm db:migrate` without shell overrides OK) | human | 11 Nov 2026 |
| H-33 | Deny rules narrowed so `.env.example` is editable (committed `ca9d3d8`) | talha.syed | 10 Nov 2026 |
| H-22 | Loyalty-rule defaults accepted as written (DECISIONS "Plan v4 defaults"); may be revised later | talha.syed | 10 Nov 2026 |
| H-32 (Mac) | `.env.local` DB roles updated, `pnpm db:reset`, app starts; Windows laptop still to do | talha.syed | 10 Nov 2026 |
| H-21 | Client confirmed in writing: launch tier (200 shops, 50,000 members, 30 req/s peak, 1,000 concurrent, 10,000-member announcement < 10 min), single-host risk (≈2 h down, ≤5 min data loss, internal target), Hostinger renewal ≈ £24.99/month | client (via talha.syed) | 10 Nov 2026 |
| H-17 | Human delegated the choice: Claude added the suggested deny rules (`Read(./.env.*)`, force-push to main, remote branch delete, `git clean`, `docker compose down -v`); real controls stay dev-only keys + pre-push hook | talha.syed | 10 Nov 2026 |
| H-25 | GitHub plan: **Free** for now (`GITHUB_MODE=free`: pre-push hook, CI on every push, manual production deploy gated on green CI). Upgrade to Pro later only if server-side branch protection is wanted | human | 9 Nov 2026 |
| H-05 | **Removed (plan v5):** the database is self-hosted on the VPS (no Neon). The owner connection string goes only into the password manager and GitHub secrets | — | 9 Nov 2026 |
| H-11 | **Merged into H-06 (plan v5):** production runs on the same VPS; no separate production VPS or database | — | 9 Nov 2026 |
| H-03 | Google OAuth dev client; localhost redirect URI; real Google sign-in verified (staging/production clients → H-28) | Syedbadeshah76 | 9 Nov 2026 |
| H-01 | Private GitHub repo `weddydev/moz-reward` pushed; collaborators added; `gh` signed in as `weddydev` | talha.syed | 8 Nov 2026 |
| — | Local tools: pnpm 12.18, Docker 29.9, gh 2.103, Node 26.11 (installed by Claude) | Claude | 8 Nov 2026 |
| H-02 | `.env.local` (dev-only keys) on the Windows laptop; shared via the password-manager note | Syedbadeshah76 | 8 Nov 2026 |
| H-10 | Sentry (free plan: **one user** — the owner; alerts forwarded to both developers per plan v5); dev `SENTRY_DSN` in `.env.local`; staging/production DSN via GitHub secrets in P0-15 | Syedbadeshah76 | 8 Nov 2026 |
| H-18 | GitHub CLI on both laptops (Mac 8 Nov; Windows gh 2.103.3, signed in as `weddydev`) | both developers | 8 Nov 2026 |
| H-19 | Windows laptop: local PostgreSQL services stopped, port 5432 free for Docker | Syedbadeshah76 | 8 Nov 2026 |
| H-16 | Reference images: 17 desktop + 11 mobile screenshots in `design/reference/` | Syedbadeshah76 | 8 Nov 2026 |
| H-21 | **Answered (plan v5):** single VPS, free tiers; client written acknowledgement still open (see Open) | client | 9 Nov 2026 |

## Steps as followed

### H-31b — Renovate isn't running
1. github.com → your avatar → Settings → Applications → **Installed GitHub Apps** → Renovate → **Configure**: check `weddydev/moz-reward` is listed under "Only select repositories" (add it if not) → Save.
2. Open https://developer.mend.io, sign in with GitHub, pick `weddydev/moz-reward`: the job log says whether Renovate ran and why it made nothing (e.g. onboarding waiting, config error).
3. Tell Claude what you saw. **Claude's part:** fix `renovate.json` if the log shows a config error, then check for the Dependency Dashboard issue after the next Monday run.

**What fixed it:** developer.mend.io → weddydev → Settings → Dependencies: Silent mode off, Automated PRs on, Require config file on, Save; then the repo page → Actions → Run Renovate scan.

### H-107 — security mailbox (16 Dec 2026)
Cloudflare → Email Service → Email Routing → Onboard Domain → `mozrewards.com` (no subdomain) → check the records are for the main domain only → Activate. Destination addresses → the shared Gmail, verified. Routing rules → Create: `security` @ `mozrewards.com`, Send to an email. Not "Email Sending".

### H-111 — usage keys (16 Dec 2026)
Cloudflare → profile → API tokens → Create token → Start from scratch → Start with an Account policy → the Moz account → Analytics & Logs → Account Analytics: Read. UptimeRobot (account "Mozrewardss") → Integrations & API → API → Read-only API key → copy. A small prompt script checked both and ran `gh secret set`. UptimeRobot's v2 errors repeat the key back (`passed_value`): never log that answer.

### H-103 — write-once audit buckets (16 Dec 2026)
R2 → Create bucket, location hint **Western Europe** (Cloudflare suggests Asia Pacific from India; it can't be changed later), default jurisdiction. Settings → Bucket Lock Rules → all objects, **Days 760** (the form starts on Indefinite); Object Lifecycle Rules → delete after 760 days. R2 → Manage API Tokens → Account API token, Object Read & Write, that bucket only; the values are shown once. Saved through a small prompt script into `~/.config/moz/audit-<env>.env` (600), then `gh secret set` from the files.

### H-46 — Cloudflare rate-limit backstop on `/s/*`
Cloudflare dashboard → mozrewards.com → Security → WAF → Rate limiting rules → Create: name `moz-shop-lookup`; expression `starts_with(http.request.uri.path, "/s/")`; characteristics **IP**; **50 requests per 10 seconds**; action **Block**, duration 10 s → Deploy. Tell Claude when done (Claude checks it from outside). Details: RUNBOOK §17. Note (P2-16 K): our own limiter now also aggregates IPv6 per /48 (10× the per-/64 allowance), so this rule is only the edge backstop for floods that never should reach the VPS.

### H-109 — secret scanning and push protection (16 Dec 2026)
GitHub → the repo → Settings → Advanced Security → bottom of the page, **Secret Protection** → Enable, then **Push protection** → On. Alerts: repo → Security → Secret scanning.

### H-124 — the app on real phones (16 Dec 2026)
Copy `twa/build/staging/app-release-signed.apk` to the phone, install, enter the staging login. Asked to check: (1) full screen, no address bar; (2) no notification question at launch, then Me → Notifications and offers → "Turn on notifications" → Android 13+ asks; (3) no Install button; (4) a real push: ask for gold at a shop, staff approve it on a laptop, the notification arrives and opens the right page (there is no "send test" button); (5) Chrome disabled, Firefox default: a toolbar shows, and email-link sign-in, Wallet, a gold request and the member card work; (6) the same without the notification question on Android 12.

### H-123 — Android tools, licence, first build (16 Dec 2026)
`~/android-sdk/cmdline-tools/latest` from `commandlinetools-linux-13114758_latest.zip` (SHA-1 checked); `sdkmanager --sdk_root=$HOME/android-sdk "platform-tools" "platforms;android-36" "build-tools;36.1.0"` and the licence read and accepted by the human. Claude: Bubblewrap 1.28.1 wants `tools/` in the SDK folder (link `tools` → `cmdline-tools/latest`) and `~/.bubblewrap/config.json` with both paths; then `twa/README.md` "Every build".

### H-122 — Android upload key (16 Dec 2026)
In the own Ubuntu terminal: `sudo apt install openjdk-17-jdk-headless`; in `twa/` the two `keytool` commands of `twa/README.md` "Once ever" (the password typed at the prompt); the key file and password into the password manager; only the `SHA256:` line to Claude.

### H-121 — P5-02 signed in on staging (16 Dec 2026)
1. Desktop Chrome, `https://staging.mozrewards.com`, demo customer by email link, Wallet, address bar → Install: opens in its own window on the Wallet. **Fine.**
2. Wallet and Me opened once, Wi-Fi off, reload: member card and "Your wallet, as of …". **Fine.**
3. Wi-Fi on, Me → Signed-in devices → Sign out, Wi-Fi off, reload: no card, no Wallet. **Fine.**

### H-120 / H-100 / H-13 / H-14 / H-26b — rows as they stood when closed (14 Dec 2026)

| ID | Priority | Task | Needed by | Why | Est. time |
|---|---|---|---|---|---|
| H-120 | 🟢 | **Staging site login file for lane B's Claude (CLAUDE.md §3 "Staging basic auth", human talha.syed 13 Dec).** So Claude can open staging itself and check each module it builds. Your part, in the WSL terminal (never paste the login into chat): `mkdir -p ~/.config/moz && install -m 600 /dev/null ~/.config/moz/staging-auth && nano ~/.config/moz/staging-auth`, type one line `user:password` (the staging site login from the password manager), save (Ctrl+O, Enter, Ctrl+X), then tell Claude "H-120 done". Claude checks it with `curl -u` (401 → 200) without printing it. **Checked by Claude 14 Dec 2026: still open (lane B still marks its staging checks NOT VERIFIED until this is done).** | Any time (staging checks wait for it) | Staging checks by Claude after each task | 2 min |
| H-100 | 🟠 | **Approved by the human 14 Dec 2026 (talha.syed): "either generate them, do whichever is free, easy and less token consuming". Claude fetches free Pexels photos (or generates them if the download is refused again) at C-224 (P5-14) or as an idle item; nothing left for the human unless the download is refused again.** **Approve the demo photo download, or drop the photos in yourself (P4-10 step D2).** Claude's download of Pexels images (`curl` to `images.pexels.com`) was refused by the auto-mode permission check, so the demo Market listings have no photos yet (the code to attach them is on `wip/P4-10` `89a30308`). Either (a) tell Claude in a session "you may download the demo listing photos from Pexels" (or allow `images.pexels.com` in the permission settings), and Claude fetches, checks and commits them; or (b) put 36 JPEGs (3 per listing, ≤ 1600 px, ≤ 200 KB, no faces or brands) in `src/server/db/seed-assets/listings/` and tell Claude their Pexels page URLs and photographers for `sources.json`. | P4-10 D2, Demo 5 screenshots (step J) | The demo Market looks empty without photos | 2 min (a) / 30 min (b) |
| H-13 | 🟢 | Test each demo on a real Android phone and a real iPhone. **Last done 13 Dec 2026 (human, Badshah, ~19:30 IST): every check listed below on a real Android phone and iPhone against staging (rounds: fix-qa-1212 Scan tab, the P3 round H-72 in the browser, the P4 game/leaderboard/review chips/broadcast screens): all working. Not possible on staging: installing the app (staging's site password blocks Chrome's manifest fetch: manifest, icons and sw.js answer 401), so H-72 steps 2 and 4 stay open. Next round at P5-14 (the P4 close had no demo; it rides on P5-14, C-224). H-72 steps 2 and 4 passed 14 Dec (talha.syed).** **PD-B (23 Nov):** on `/dev/molten`, the member card's tilt and idle sway (iOS + Android), its 3D flip in Safari, and the slider's touch drag. PD-C adds the floating dock (PD-07). **P2-02 (29 Nov):** on an iPhone in Safari, staff `/dashboard/scan`: allow the camera, scan a customer's member QR from a second phone and see the award panel open (the jsQR path; its WebKit E2E is quarantined, C-114). ~~**fix-qa-1212 (13 Dec):** on an iPhone in Safari, customer **Scan** tab: allow the camera, scan a shop's counter QR and see that shop's page open (the same jsQR path; its WebKit E2E reads through the stub until C-114).~~ **Passed 13 Dec ~19:00 IST (Badshah, real iPhone, staging).** **P3 round: H-72** (Demo 4 checklist; done 14 Dec 2026, HUMAN_TASKS_DONE) | Every phase end; PD items by the PD phase close | Real-device check | 15 min / phase |
| H-14 | 🟢 | Send the client the demo notes and collect feedback. **Last done 13 Dec 2026 (Badshah): Demo 3 (P2) and Demo 4 (P3) notes handed over for the client; marked complete by the human without recording a client reply (human's choice, 13 Dec). Next at P5-14 (the P4 close had no demo; C-224).** | Every phase end | Client sign-off | — |
| H-26b | 🟢 | **Delete the backup private key from the Windows laptop's GnuPG keyring.** The password-manager copy is proven (both staging `backup:verify` runs passed from it, 16 Nov), so the keyring copy is no longer needed; steps below | **After the P3 close** (human 8 Dec: optional, not needed for demo-ready; was: Any time (H-26 leftover)) | The private key should live only in the password manager (H-26) | 2 min |

### H-26b — Delete the backup private key from the Windows keyring
1. On the Windows laptop, in PowerShell (Gpg4win): `gpg --delete-secret-keys 1D1D1BF1F6FDA0F2EDA8FAA0D356B5CAA21C0F58` and confirm the prompts. The public key stays.
2. `gpg -K` must no longer list that fingerprint. Tell Claude "H-26b done".
3. Later restores and the phase-end check (H-29) import the private key from the password manager ("Moz Rewards backup key") when needed.

### H-45 — row as it stood when done (14 Dec 2026)

| ID | Priority | Task | Needed by | Why | Est. time |
|---|---|---|---|---|---|
| H-45 | 🟠 | **UptimeRobot staging monitors: mostly done (Syed, 26 Nov).** Done in account "Mozrewardss" (H-27 login): HTTP(s) `https://staging.mozrewards.com/api/health/ready` and `…/api/health/worker`, Keyword `…/api/health/live` for `"status":"ok"` (case-insensitive, incident when it does NOT exist; first saved inverted, one false incident, fixed), all 5 min, tag `staging`, all Up; email alerts to the account's own address; Syed signed in to the phone app. **Left:** only (c). (b) done (talha.syed, confirmed 14 Dec 2026): Talha's email and the app on Talha's phone are alert contacts. (a) done 1 Dec (Syed): Push ticked and saved on all 4 monitors (a 4th, HTTP `https://staging.mozrewards.com`, exists too); the push itself is proven in (c); (c) tell Claude, who stops the staging web container briefly for the phone-alert test on both phones. | **After the P3 close** (human 8 Dec: optional, not needed for demo-ready; was: P1-18 (C-48; was "P0-15 E", carried when P0 closed 17 Nov)) | Outside uptime alerts are a P0-15 acceptance criterion, carried to P1-18 | 5 min + alert test with Claude |

### H-72 / H-67 / H-65 / H-79 — rows as they stood when done (14 Dec 2026)

| ID | Priority | Task | Needed by | Why | Est. time |
|---|---|---|---|---|---|
| H-72 | 🟠 | **Demo 4 real-device checklist (P3 close; this is H-13's P3 round).** **Owner of the open steps 2 and 4 (+ relaunch check): talha.syed (Badshah, 13 Dec); **staging is installable since 13 Dec 23:20 IST** (fu-B-pwa-staging, Deploy 49141361696; SIGNALS 23:25). Passing them also closes H-67.** **13 Dec (Badshah): steps 1, 3, 5 passed ("all things working"); open: steps 2 and 4 (installed app + push), blocked on staging because the site password makes the app not installable — needs the staging install fix (manifest, icons, sw.js through basic auth; human said yes 13 Dec: idle item fu-B-pwa-staging). When it is on staging, also: after installing, force-stop Chrome (iPhone: close the app), relaunch the installed app: the staging password prompt should appear (if not, open staging in a browser tab first, then the app) — NOT VERIFIED until seen. The offline card can't be tested on staging (its offline page is behind the password).** Claude's part first: deploys the P3 close to staging, re-seeds the demo data, says when staging is ready, and sends a test notice whenever you say a device is subscribed. Your part, with the demo accounts from the password-manager note "Moz Rewards staging demo accounts" (DEMO_GUIDE §1; authenticator codes for owner and staff) and the staging site password: (0) optional: watch the Demo 4 rehearsal videos on talha.syed's Mac (`.artifacts/P3-14/demo/Demo4/`, `demo4-index.md` lists them by script step). (1) **Android phone, Chrome:** open staging, sign in as a demo customer; open a shop you belong to, rate the visit with 1 star, then with 5 stars: the same two choices both times; pick phrases, tap "Help me write it" (a draft appears), "Post on Google" opens Google; open Offers → "Near me" (allow location, or refuse and type a postcode), open an offer and claim it; Me → the monthly recap shows; share a reward card and pick WhatsApp: WhatsApp opens with the picture (don't send it). (2) **Android, installed app:** Chrome menu → "Install app" (or "Add to Home screen"), open it from the home screen, sign in, Notifications → Settings (gear) → "Turn on notifications", allow, lock the phone, tell Claude; the test notice arrives with the Moz Rewards icon and opens the right page when tapped. (3) **iPhone, Safari:** the same checks as (1); also, before installing, Notifications → Settings shows the "add to Home Screen first" guide, not a Turn on button. (4) **iPhone, installed:** Safari → Share → "Add to Home Screen", open it, sign in, turn notifications on, allow, lock, tell Claude; the notice arrives and opens the app. (5) **Desktop (Chrome or Safari, a wide window):** as the demo **owner**: create a Daily Drop with a banner design and publish it (needs H-08b's storage on staging: until then it can't finish there, so skip it and show the video), switch on a happy hour, open Suggestions and send a birthday treat to one customer and skip a win-back for another (the treat shows in that customer's inbox on the phone, if it is the phone's account); as demo **staff**: confirm the claim from (1), then, after the phone asks for gold at the demo shop, approve it and see the multiplied gold. (6) Tell Claude which devices passed (a screenshot of anything wrong); Claude ticks the Demo 4 checklist line in DEMO_NOTES. If (2) and (4) pass, H-67 is done too. | **Before the client demo** | Demo 4's script on real devices: real push, the phone's share menu (WhatsApp) and the installed app can't be automated (P3-14 criterion 11, P3 definition of done) | 40 min |
| H-67 | 🟠 | **Real-device push check (P3-07).** **Owner: talha.syed, done together with H-72 steps 2 and 4 (13 Dec).** **Staging is ready now (6 Dec, release `4f169229` with the P3-C close).** Claude sends the test notice once you say your phone is subscribed. **iPhone also checks the install guide (QN):** before Add to Home Screen, Safari's Notifications → Settings should show the "add to Home Screen first" guide, not a Turn on button. Your part: (1) **Android:** in Chrome on your Android phone, sign in on staging, open Notifications → Settings (gear) → "Turn on notifications", allow; lock the phone; tell Claude, who sends a test notice; check it arrives with the Moz Rewards icon and opens the right page when tapped. (2) **iPhone:** in Safari open staging, Share → Add to Home Screen, open the installed app, sign in, Notifications → Settings → "Turn on notifications", allow; lock; Claude sends a notice; check it arrives and opens the app. (3) In both, turn notifications off in the phone's settings and confirm the Settings screen then says they are blocked (no new prompt). Tell Claude the result for each phone (or what went wrong, with a screenshot). | **After P4, at P5-11** (human 9 Dec: "consider it done, I'll look into it after P4"; blocks nothing before P5-11; C-208; was: after the P3 close, human 8 Dec) | Brief Verify: a real push on Android Chrome and an installed iOS PWA; Playwright has no real push service | 15 min |
| H-65 | 🟠 | **Switch review help on in staging and make one draft (P3-02b Verify).** Claude does the deploy check and the smoke first and tells you when staging runs `b089234c` or later. Your part: (1) sign in to staging as the demo **admin owner** (password manager, codes in your authenticator, DEMO_GUIDE), open **Content settings**, switch **Review help on**; the card says "Now: on". (2) In another browser, sign in as any demo **customer** (all are seeded as 18+), open a shop you are a member of, rate the visit, pick a phrase, press **Help me write it ✦**: the note becomes "N out of 5. …" and "Suggested wording, edit it to make it yours." shows. (3) Tell Claude it worked (or what you saw); Claude records it in SESSION_LOG. Production stays off until launch. | **Now: you saw no AI suggestion on staging (11 Dec) because this switch is still off**; at the latest at the client demo (human 9 Dec: "I'll do it when giving the demo"; blocks nothing: for P3-14's Demo 4 dry-run video Claude switches review help on in staging itself as the demo admin owner; was: after the P3 close, human 8 Dec) | P3-02b's Verify needs a real admin-owner session on staging (basic auth, admin IP allowlist, your TOTP), which Claude can't use | 5 min |
| H-79 | 🟢 | **Decide: private offers list for shops (P4-10 criterion 13, P3-06 security LOW).** A shop can't end a sent private offer early (an admin can). Options: (a) **default**: keep it so: an admin ends one on the shop's request (RUNBOOK line); (b) build a small shop screen listing sent private offers with an End button. Tell Claude a or b. | P4-10 | PRODUCT §8 is silent; the criterion needs your word either way | 1 min |

### H-97 — VPS key in an ssh-agent (13 Dec 2026)
As written in HUMAN_TASKS: `eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin` (passphrase typed by the human), agent socket at `~/.ssh/moz-agent.sock`; Claude ran its part with `SSH_AUTH_SOCK=~/.ssh/moz-agent.sock` and `VPS_SSH_USER=badeshah`. Row as it stood: H-97   🟠   **Load the VPS key for the P4-08 staging latency run (C-312).** Your part: in the WSL terminal, `eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin` (type the passphrase), then tell Claude the agent is up. Claude's part: staging freeze, run `pnpm fraud:latency --make-awards 20` on the VPS worker, record p95, open staging.   P4-C close   P4-08's criterion "flag raised p95 < 60 s on staging"   2 min **Also for the P4-C close (12 Dec 19:15):** with the agent up Claude runs the P4-C host smoke (routes behind the staging gate, `/api/test/*` 404, migrations 0131/0132 applied, broadcasts s …

### H-08b — staging storage on R2 (12 Dec 2026)
As written in the H-08b row of HUMAN_TASKS on 12 Dec (commit `eadaf970`), steps 1–9, with a step-by-step version given in chat. Bucket location hint Western Europe, default jurisdiction. The `chmod 600` didn't take; Claude set it. The 419 dead-lettered storage jobs from before were left unresolved (a hand edit would skip the discard's queue removal and audit; FOLLOWUPS).

### H-87 — `gate:phase --part local` for P2-16 (lane A, Mac, from 8 Dec 21:50 IST; also P3-14 criterion 1's local part)
**ON HOLD (Badshah, 8 Dec 2026):** not started again until after the P3 close and the client demo, and only once P2 and P3 are demo-ready. **Partial WSL runs of 8 Dec (worktree `../moz-gate-P2-16` at `738f4021`, kept), NOT VERIFIED:** the full gate stopped at the 5-project E2E step (no verdict); separate partial runs: Lighthouse 2 passed / 4 failed, `@visual` 3 passed / 7 failed, mutation stopped at 615/1308 mutants. Nothing is running; containers are down. When resumed, start again at step 1 below (a newer commit, so a fresh run).

**Resume notes (8 Dec, this laptop; read before re-running).** Why it failed: the full 5-project E2E (4 workers, Linux container) is too heavy for the WSL laptop: 71 timeouts in 82 min, WebKit WatchDog aborts, then Windows stopped the VM (KI-333). Fast path the human asked for ("bare minimum", DECISIONS "H-87 minimal scope" on `wip/P2-16-H87`): take check/int/build/bundle from a local run and **E2E from CI**: `gh workflow run ci.yml --ref main` runs every spec on WebKit + iphone14 (manual run = every-page) plus Chromium projects and `@perf` (8 Dec: 48061506802 green on `a89615da`); `@fps`: `gh workflow run scheduled.yml -f suite=perf` (48061546695: celebration long task 77 ms once, cold; spec-repeat ×15 48065780719 green, KI-70). **Don't** dispatch `scheduled.yml -f suite=e2e`: its single job hits `timeout-minutes: 60` (48050451415 cancelled). Local light steps: live providers (storage ✅, email skipped = NOT VERIFIED without real keys), Lighthouse (the 4 overs are fixed by the ceilings on `wip/P2-16-H87`, human's yes), `@visual` (portal shells refreshed on `wip/P2-16-H87`; `token-page` 1440 never "stable" in the container, 390 passes; FOLLOWUPS), mutation on the 11 modules changed since the P1 close: needs lane A's KI-224 test fix (`5e931721`, on main once P3-14 lands) and a wider integration `testTimeout` for the run (Stryker's per-test coverage pushes P2-13 erasure / P3-08 scheduled-send past 15 s; untracked `vitest.h87.config.mts` + `stryker.h87.config.mjs` in `../moz-gate-P2-16`, `--dryRunTimeoutMinutes 40`). Coverage thresholds: CI's coverage job (the laptop run failed only on the KI-81 warm-up hook under load).

**Mac run, 8 Dec 11:19 IST, main `9a3c703e` (code = `9eec6a9f`, CI 47978831857 green; C-209 then closed with no code change):** stopped by the human in E2E. PASS: typecheck, lint, format, titles, test-int 5986/5986, production build, check:bundle. FAIL: test:unit 10/4229, all in `scripts/gate-staging-run.test.ts` (K3/K4), `flock: command not found` on macOS (KI-226), so coverage failed too (no threshold missed). Not run: E2E (5 projects), perf, mutation, live providers, Lighthouse.

**Evidence note (lane B decides):** KI-333 and TESTING §10 say a laptop's WebKit and a slower laptop's perf numbers are no evidence, which is why H-87 was on the Mac. On WSL gate:phase runs E2E and perf in the Linux Playwright container (the same browsers as CI). If lane B decides that verdict doesn't count, the run goes back to the Mac (`brew install flock` first) and is handed back to lane A.

**Claude on the WSL laptop does all of this** (the developer only says go; nothing else CPU-heavy on the laptop while it runs):
1. Pick the commit: newest origin/main commit whose `CI` workflow is green (`gh run list --branch main -L 10 --json headSha,conclusion,workflowName`); check nothing but docs/progress changed after it.
2. Worktree on WSL's Linux filesystem: `git worktree add ../moz-gate-P2-16 <commit>` (if it already exists: `git -C ../moz-gate-P2-16 checkout --detach <commit>`).
3. In the worktree: its own `pnpm install --frozen-lockfile`, **never a `node_modules` symlink** (KI-145; `readlink node_modules/next` must start with `.pnpm/`, or the build, E2E and perf steps all fail).
4. Link the env file from the main checkout: `ln -s <main checkout>/.env.local .env.local` (KI-128; without it the unit tests fail). The WSL `.env.local` lacks `S3_PRIVATE_BUCKET` (KI-98): `export S3_PRIVATE_BUCKET=moz-rewards-private` in the shell that starts the gate, or test-int fails on the receipt tests.
5. `command -v flock` must print a path (util-linux; WSL Ubuntu has it). If empty: `sudo apt install util-linux` (the developer types the sudo password), else the 10 wrapper tests fail as on the Mac (KI-226).
6. `pnpm services:up`. If the local dev DB has migrations from another branch (lane B's P2-16 scratch branches or anything not on main), `pnpm db:reset` in the worktree first (refuses unless APP_ENV=local and localhost). Afterwards, back on a branch with extra migrations, `pnpm db:reset` there again.
7. Check for leftovers first (`pgrep -fl "next-server|next start|playwright"`, stray `gate-staging-run` wrappers: KI-341) and stop orphans; staging need not be frozen (local part only).
8. Start in the background with a log: `pnpm gate:phase --part local > .artifacts/h87-gate-$(date +%Y%m%d-%H%M).log 2>&1`. E2E and perf go to the Linux container automatically on a Linux host (KI-333). Step logs: `.artifacts/gate/`. Don't watch it with sleep loops; read the result when it ends.
9. Record the verdict per step in lane B's PROGRESS block and SESSION_LOG, add or update KNOWN_ISSUES for anything new, and stop the containers and servers it leaves.


### H-91 — repair `~/moz-main-B`, then update the host's `moz-deploy`
`~/moz-main-B` shows staged changes nobody made (the `pnpm parallel` script moved `main` under that folder, KI-304; fixed on `wip/parallel-main-sync`). Nothing in it is yours, so: `git -C ~/moz-main-B restore --staged --worktree .` then `git -C ~/moz-main-B pull` (status must be clean). Then the H-91 row's commands. Never run git in `~/moz-reward` (Claude's working tree).


### H-89 / H-90 — host helpers + exemption self-test
From `~/moz-main-B` (main, pulled): `eval "$(ssh-agent -s)" && ssh-add ~/.ssh/moz_admin`; `scp -r infra badeshah@72.61.17.208:moz-infra`; `ssh -t badeshah@72.61.17.208 "sudo bash moz-infra/host/harden.sh"`; then the H-90 one-liner (write `/etc/moz/staging/env/load-test.env` with a 10-min expiry, `systemctl start moz-load-test-prune`, journal, `docker inspect … | grep -c ^LOAD_TEST_IP=` → 0); then `ssh badeshah@72.61.17.208 "rm -rf moz-infra; sudo sha256sum /usr/local/sbin/moz-deploy"`.

### H-80 — Delete leftover remote branches
In `~/moz-reward` (WSL): `git push origin --delete wip/P2-13-f2 wip/dbg-P2-13-1 wip/P2-C-close wip/P2-C-close-flake wip/dbg-P2-C-J2 wip/dbg-P2-16-1 wip/dbg-P2-16-2 wip/dbg-P2-16-3`, then `git push origin --delete wip/dbg-P2-16-cel wip/dbg-P2-16-scan`. Claude can't delete remote branches (KI-209 guard declines it at the prompt).

### H-81 — Sentry for the P2-C close release
Claude said when staging ran the P2-C close merge (`81b5f550` or later; it ran `604dd7c6`) and the smoke had passed. Your part: in Sentry (H-34 login) → Issues, environment `staging`, filter to that release, last 24 h → tell Claude "H-81 done, no new errors" or paste the issue titles (not the event payloads).

### H-60 — AI review help and under-18s
The terms: https://aistudio.google.com/docs/terms (age requirements). Choose one:
1. **Keep Gemini, with a written OK.** Ask Google (Google Cloud sales or support) or the client's solicitor (with H-23): "Our UK loyalty app accepts members aged 13 and over. One optional feature sends a customer's review notes to the Gemini API, and our server allows it only for customers who confirmed they are 18 or over. Do the API terms allow this?" Save the written answer in the password manager.
2. **Use another provider** whose terms allow an app open to 13-year-olds. A new paid provider needs your approval and an entry in `docs/compliance/PROCESSOR_REGISTER.md`; Claude can compare providers if you ask.
3. **Leave the feature off.** Nothing else depends on it.

Tell Claude "H-60: option 1, 2 or 3" and who gave the OK. **Claude's part:** record it in DECISIONS, update the register and DPIA, and only then go on with H-09 and the flag.

### H-09 — Gemini (paid tier)
**Do H-60 first.** Create no key until it is decided.
1. aistudio.google.com → project `Moz Rewards` → set up billing (pay-as-you-go) → **confirm the project is on the paid tier** (the app accepts any key; on the free tier Google may use customers' notes to improve its products) → set a **project spend cap** (Billing → spend cap) → create an API key.
2. Dev key → `.env.local` as `AI_API_KEY`; staging/production key (one each) → GitHub secrets `AI_API_KEY_STAGING` and `AI_API_KEY_PRODUCTION` yourself; the next deploy passes it to the web containers only. The feature stays off (flag) until the key exists; the app also enforces its own daily cap.

_Moved here unchanged from HUMAN_TASKS.md (23 Nov 2026). Dates and targets in them are historical._

### H-39 — SSH for Claude on the Windows laptop (P0-15)
1. Open **PowerShell as Administrator** and run: `Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent`
2. In a normal PowerShell: `ssh-add $env:USERPROFILE\.ssh\id_ed25519` and type the key's passphrase at the prompt (never in chat). The agent keeps it across reboots.
3. Tell Claude "H-39 done". Claude checks `ssh root@72.61.17.208` with Windows OpenSSH, then does the rest itself. **Claude's part:** if `DEPLOY_SSH_KEY` turns out to have a passphrase too (CI can't type one), Claude makes a new passphrase-less CI deploy key, installs its public half on the VPS for the `deploy` user only and replaces the GitHub secret with `gh secret set DEPLOY_SSH_KEY < file`, without displaying it. *(13 Nov: it does have a passphrase; the new key `~/.ssh/moz_ci_deploy` is made and its public half is in `infra/host/files/deploy_ci.pub`; the secret is replaced in step C.)*
4. Good to know: after the hardening run, **root can no longer log in over SSH**. You log in as `badeshah@72.61.17.208`, the other developer as `talha@…` (the same keys as today, with `sudo`). Hostinger's browser console (hPanel → VPS → Browser terminal) stays the way in if SSH ever breaks.

### H-43 — Confirm the VPS host key (any time; Claude already checked it from two networks)
1. Either Hostinger hPanel → VPS → `72.61.17.208` → **Browser terminal**, run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`; or on the Windows laptop (PowerShell) run `ssh-keygen -F 72.61.17.208 -l`.
2. The line must contain `SHA256:cufEaKzIwDX5dUJqtLL8wdluH2IKPzmUw5fnTm8/PqI`. Tell Claude "H-43 matches" (or the line, which is not secret). A mismatch: stop using SSH to the server and tell Claude.

### H-40 — Cloudflare origin settings for staging (P0-15; replaces the Tunnel until launch, T-5)
All in the normal Cloudflare dashboard → zone **mozrewards.com** (no Zero Trust, no card).
1. **DNS → Records → Add record:** type `A`, name `staging`, IPv4 `72.61.17.208`, **Proxy status: Proxied (orange cloud)**, TTL Auto → Save. (If a `staging` record exists, edit it to this.) Until Claude's first deploy the page shows a Cloudflare 521 error; that's expected.
2. **SSL/TLS → Overview → Configure → Full (strict)** → Save.
3. **SSL/TLS → Origin Server → Authenticated Origin Pulls:** switch **On**.
4. **SSL/TLS → Origin Server → Create Certificate:** "Generate private key and CSR with Cloudflare", key type **ECC**, hostnames: only `staging.mozrewards.com` (remove the defaults), validity 15 years, format **PEM** → Create.
5. With that page still open, in a terminal in the repo (nothing is echoed; the value goes from the clipboard straight to GitHub):
   - click **Copy** under *Private key*, then run `pbpaste | gh secret set CLOUDFLARE_ORIGIN_KEY_STAGING`
   - click **Copy** under *Origin certificate*, then run `pbpaste | gh secret set CLOUDFLARE_ORIGIN_CERT_STAGING`
   - clear the clipboard: `pbcopy < /dev/null`
   (Windows: `Get-Clipboard -Raw | gh secret set …`.) Also save both in the password manager ("Moz Rewards staging origin certificate") — the private key is shown only once.
6. Tell Claude "H-40 done". **Claude's part:** check the two secrets exist (names only), then Compose/Caddy (Origin certificate, client-certificate check for origin pulls, Cloudflare IP ranges as trusted proxies), the firewall (443 only from Cloudflare's published ranges, refreshed by a timer; 80 closed), deploy smoke through `https://staging.mozrewards.com`, RUNBOOK, and a test that a direct hit on the VPS IP fails.

### H-41 — Staging secrets and alert emails (P0-15)
1. **Claude's part (done 13 Nov):** `node scripts/deploy-secrets.mjs staging` set every generated staging secret in GitHub (app keys, `DB_OWNER_PASSWORD_STAGING`, `BASIC_AUTH_PASSWORD_STAGING`) and wrote their values once to `C:\Users\DELL\moz-secrets-staging-2026-11-13.env` (the file exists now). Claude also replaced `DEPLOY_SSH_KEY` with the passphrase-less CI key (13 Nov).
2. Open that file, copy its lines into a password-manager note "Moz Rewards staging secrets". `BASIC_AUTH_PASSWORD_STAGING` is your staging login (user `moz`) for https://staging.mozrewards.com.
3. Delete the file with Shift+Delete (not the Recycle Bin).
4. In a terminal in the repo: `gh secret set ALERT_EMAILS_STAGING`, then type both developers' email addresses separated by a comma at the prompt.
   **Or, from the Mac (option (a), 14 Nov):** tell Claude "H-41: a". Claude deletes the 7 generated staging secrets (nothing has been deployed with them) and re-runs `node scripts/deploy-secrets.mjs staging`, which writes a new file in the Mac's home folder; you do steps 2–4 with that file, and the Windows file is just deleted as obsolete.
5. Tell Claude "H-41 done".

### H-42 fix — narrow keys and default retention (15 Nov; Claude installed `b2` 5.0.3 via brew)
1. Backblaze dashboard → Application Keys → **Add a New Application Key**: name `moz-temp-admin`, bucket **All**, type **Read and Write**, duration **3600** seconds. Keep the box open.
2. VS Code terminal: `b2 account authorize` → paste the keyID at the first prompt, the applicationKey at the second (hidden). It must print your account info, not an error. Then `pbcopy < /dev/null`. The temporary key is never saved anywhere else.
3. Tell Claude "b2 signed in". **Claude's part:** `b2 key list --long` (names/capabilities only), delete `moz-backups-staging` and `moz-backups-production`, `b2 bucket update --default-retention-mode governance --default-retention-period "35 days"`, create both keys with `--bucket mozrewards-backups-dfd829 --name-prefix <env>/ … listFiles,writeFiles`, pipe them straight into the four `gh secret set` (no display) and a 0600 file `~/moz-b2-keys-2026-11-15.env`, re-run the read-only check, report `moz-backups-restore`'s capabilities, then delete `moz-temp-admin` and `b2 account clear`.
4. Replace the two server keys in the password-manager note "Moz Rewards backups B2" with the file's lines; `rm -P ~/moz-b2-keys-2026-11-15.env`.

### H-42 — Backblaze B2 for backups (P0-15 step D)
Bucket `mozrewards-backups-dfd829`. Claude never sees the key values.
1. Bucket Settings → **Object Lock: enable**, default retention **Governance, 35 days**. (Staging objects get 7 days from the upload itself; Claude's script sets it.)
2. Lifecycle Settings → **custom rules** instead of "keep only the last version": prefix `production/`: hide after 34 days, delete 1 day after hiding; prefix `staging/`: hide after 7 days, delete 1 day after hiding; and "cancel unfinished large files after 1 day" if offered.
3. Application Keys → **Add a New Application Key**, three times (tick no other capability than listed; never "bypass governance"):
   - `moz-backups-staging`: bucket `mozrewards-backups-dfd829`, **File name prefix `staging/`**, type **Write Only**, plus **List** if B2 offers it separately.
   - `moz-backups-production`: the same with prefix `production/`.
   - `moz-backups-restore`: the whole bucket, **Read Only** (developers' laptops, `pnpm backup:verify`).
   - After creating each key, B2 lists its capabilities. If a host key shows `deleteFiles`, `bypassGovernance` or `readFiles`, delete it and tell Claude: Claude then gives you a one-line `b2 key create … listFiles,writeFiles` command with exact capabilities (Claude has not confirmed what the dashboard's "Write Only" type includes).
4. Put each keyID + applicationKey into the password-manager note "Moz Rewards backups B2" (it is shown once).
5. In a terminal in the repo, set the two host keys (paste at each prompt; nothing is echoed): `gh secret set B2_BACKUP_KEY_ID_STAGING`, `gh secret set B2_BACKUP_KEY_STAGING`, `gh secret set B2_BACKUP_KEY_ID_PRODUCTION`, `gh secret set B2_BACKUP_KEY_PRODUCTION`. The restore key goes into **no** GitHub secret.
6. After Claude reports the first staging backup checked (D4): delete the old read/write key `moz-backups`.
7. Tell Claude "H-42 done" (and whether Object Lock could be enabled on the existing bucket; if not, Claude adapts the plan).

### H-25 — GitHub plan (decide before P0-14 finishes)
GitHub Free on a **private** repo has no branch protection, no rulesets, no auto-merge and no environments (verified on docs.github.com, 9 Nov 2026). Required reviewers on environments are not available for private repos even on Pro/Team, so neither option relies on them.
- **(a) Recommended — GitHub Pro (owner account) or Team:** about $4/month (GitHub's pricing page lists Team at $4 per user/month; check the Pro price at checkout). Then branch protection (CI required, no force-push, no deletion of `main`), auto-merge and environment secrets work. github.com → Settings → Billing and plans → Upgrade.
- **(b) Stay Free:** no server-side protection; the committed pre-push hook refuses force-pushes and failing gates; CI runs on every push; the production deploy is a manual `workflow_dispatch` that refuses a commit without a green CI run; secrets are repository secrets.
Tell Claude "H-25: pro" or "H-25: free"; Claude sets `GITHUB_MODE` in PROGRESS.md and configures the repo accordingly.

### H-07 — Domain + Cloudflare (do this early: H-04, H-20 and H-28 depend on the domain)
1. Buy a domain (e.g. `mozrewards.co.uk`) — Cloudflare Registrar is simplest (DNS already on Cloudflare).
2. If bought elsewhere: Cloudflare → Add a site → Free plan → copy the two nameservers → set them at your registrar.
3. Tell Claude the domain name. Claude lists the exact DNS records and the Tunnel hostnames (`staging.<domain>`, later the production names); there are no A records pointing at the VPS (Cloudflare Tunnel only).

### H-06 — Hostinger KVM 4 (production + staging)
1. hostinger.com/uk/vps-hosting → **KVM 4** (4 vCPU, 16 GB RAM, 200 GB NVMe) → location **United Kingdom** → OS **Ubuntu 24.04 LTS**. Note the price: the first term is a promo (about £9.99/month on 24 months); **renewal is about £24.99/month** — tell the client (H-21).
2. Add **both developers'** SSH public keys during setup (`cat ~/.ssh/id_ed25519.pub`; if missing: `ssh-keygen -t ed25519`).
3. Create a deploy key for GitHub Actions on your laptop: `ssh-keygen -t ed25519 -f ~/.ssh/moz_deploy -N ""`. Add the **public** key to the VPS (`ssh-copy-id -i ~/.ssh/moz_deploy.pub root@<IP>`; Claude's hardening script moves it to the `deploy` user). Put the **private** key into GitHub yourself: `gh secret set DEPLOY_SSH_KEY < ~/.ssh/moz_deploy` — never paste it into chat.
4. Give Claude the **IP address** only. Claude writes and runs the hardening script (deploy user, key-only SSH, firewall default-deny, fail2ban, unattended upgrades, swap, Docker) over SSH.
5. Hostinger's weekly backups are free and on by default — leave them on as an extra layer; our own encrypted backups are the real ones.

### H-08 — Cloudflare R2: two buckets
1. Cloudflare → R2 → enable (free tier: 10 GB storage in total, no egress charge).
2. Create bucket `moz-rewards` (uploads) and bucket `moz-rewards-backups` (backups), location hint Europe. For staging use a separate bucket `moz-rewards-staging` (or a `staging/` prefix — Claude will say which in P0-15).
3. R2 → Manage API tokens → create **two** tokens, each **Object Read & Write, one bucket only**: one for `moz-rewards`, one for `moz-rewards-backups`.
4. Put the values into GitHub secrets yourself (Claude gives the exact `gh secret set` names in P0-15) and the password manager. Do not paste them into chat.

### H-26 — Backup encryption key (OpenPGP, one pair for dumps and WAL)
wal-g (the continuous WAL archiver) supports OpenPGP but not `age`, so one OpenPGP key pair encrypts both the nightly dumps and the WAL archive (plan v5, human's choice).
1. Install GnuPG (`brew install gnupg` / `winget install GnuPG.Gpg4win`).
2. `gpg --quick-generate-key "Moz Rewards backups <backups@<domain>>" rsa4096 encrypt never` (choose a strong passphrase; store it in the password manager).
3. Export: `gpg --armor --export-secret-keys "Moz Rewards backups" > moz-backup-private.asc` → put the file's contents and the passphrase into the password manager (both developers), then delete the file. The private key must **never** be on the VPS or in GitHub.
4. `gpg --armor --export "Moz Rewards backups" > moz-backup-public.asc` → give Claude this **public** key (safe to share).
5. Restores and the phase-end decrypt test are done by a developer who imports the private key from the password manager on their laptop.

### H-27 — UptimeRobot
1. uptimerobot.com → free account (one login; free plan allows commercial use, 50 monitors, 5-minute checks).
2. Install the UptimeRobot app on **both** phones and sign in with that login; add both developers' emails as alert contacts.
3. Tell Claude "H-27 done"; Claude lists the monitors to add (staging now, production at launch).

### H-04 — Email (Resend primary, Brevo failover)
Sending subdomain **`mail.mozrewards.com`**; sender `Moz Rewards <hello@mail.mozrewards.com>`. Every record in Cloudflare is **DNS only** (grey cloud).
1. **Resend** (resend.com, shared Gmail, 2FA): Domains → Add `mail.mozrewards.com`, region Ireland (eu-west-1) → DNS via "Auto configure with Cloudflare" if offered, else copy each record (MX + SPF TXT on `send.mail`, DKIM TXT on `resend._domainkey.mail`) → Verify. API Keys → `moz-staging`, Sending access, that domain → password manager.
2. **Brevo** (brevo.com, shared Gmail, 2FA; company details: Moz Rewards, mozrewards.com, UK address; account review up to ~1 day): Senders, Domains → Add `mail.mozrewards.com` → authenticate (automatic with Cloudflare if offered, else brevo-code TXT, two DKIM CNAMEs, DMARC TXT on `_dmarc`) → Senders → `hello@mail.mozrewards.com`. SMTP & API → API key `moz-staging` → password manager. If "Authorised IPs" blocking is on, leave it: Claude asks for the VPS IP to be added at the first staging send.
3. **Stop and show Claude** if Cloudflare reports an existing record with the same name, or two `v=spf1` TXT records would sit on one name.
4. `gh secret set EMAIL_API_KEY_STAGING` (Resend `re_…`) and `gh secret set EMAIL_FALLBACK_API_KEY_STAGING` (Brevo `xkeysib-…`) at the hidden prompts. Tell Claude "H-04 done" with screenshots of both Domains pages showing Verified. Claude sets the non-secret settings (`EMAIL_PROVIDER=resend`, `EMAIL_FALLBACK_PROVIDER=brevo`, `EMAIL_FROM`) and runs `pnpm test:live` on staging.

### H-20 — Turnstile keys (needs the Cloudflare account from H-07)
1. dash.cloudflare.com → **Turnstile** (account level) → **Add widget** → name `Moz Rewards staging` → hostname **`staging.mozrewards.com` only** (no `localhost`: local/test run without a real key; production gets its own widget at launch) → mode **Managed**, pre-clearance **No** → Create.
2. Secret key → `gh secret set TURNSTILE_SECRET_KEY_STAGING` (paste at the hidden prompt) and the password manager note "Moz Rewards Turnstile (staging)". Never in chat.
3. Site key (public by design) → paste it to Claude, who sets `NEXT_PUBLIC_TURNSTILE_SITE_KEY_STAGING` and checks `gh secret list`.

### H-28 — Google OAuth for staging and production
Sign-in-only apps (scopes `openid email profile`) are exempt from Google's "Testing" limits (no 100-user cap, no 7-day expiry); publishing is needed only to show the app name and logo.
1. Google Cloud → project `Moz Rewards` → Google Auth Platform → Clients → **Create client** (Web) named "Moz Rewards staging": origin `https://staging.<domain>`, redirect `https://staging.<domain>/api/auth/callback/google`.
2. Before P5-04: create "Moz Rewards production" with the production origin/redirect.
3. Client secrets → GitHub secrets yourself (`gh secret set GOOGLE_CLIENT_SECRET_STAGING` etc.) and the password manager. The localhost dev client stays as it is.
4. Before P5-04: Branding → app name, logo, support email, privacy policy and terms URLs → **Publish app** → complete brand verification (automated in minutes, or 2–3 working days).

### H-21 — Launch numbers and single-host risk (client)
Answered: one VPS and free tiers (no multi-host, no managed HA database, no paid service tiers). Still needed from the client, in writing (an email is enough):
1. Confirm the **launch tier**: 200 shops, 50,000 members, 30 requests/second at peak, 1,000 people with the app open at once, an announcement reaching 10,000 members in under 10 minutes.
2. Accept the single-host risk: if the VPS fails the service can be down for up to about **2 hours** while it is rebuilt, and up to **5 minutes** of data may be lost; this is an internal target, not an SLA.
3. Budget for the Hostinger **renewal price** (about £24.99/month after the promo term).
4. Tell Claude the answers; Claude records them in DECISIONS.

### H-17 — Claude Code permissions (your decision)
Deny rules in `.claude/settings.json` are **best effort**: denying `cat .env*` still leaves `grep`, `node -e`, `cp`, `docker compose exec`; and rules match by prefix, so `git push origin main --force` slips past `git push --force:*`. The real controls are:
- **dev-only keys on laptops** (the secrets rule above): there is nothing valuable for a tool to read locally;
- **server-side protection** against force-push and deletion of `main` (H-25 option a);
- the committed **pre-push hook** if you stay on GitHub Free.
Suggested extra deny entries you may add yourself: `Read(./.env.*)`, `Bash(docker compose down -v:*)`, `Bash(git push origin --delete:*)`, `Bash(git clean:*)`. Commit the change yourself (or tell Claude exactly which entries to set).

### H-22 — Loyalty-rule defaults (client)
1. Read PRODUCT §4 (leave/rejoin), §5 (award guards, reversals, platform cap), §6 (progress, expiry, redemption, programme changes, streak/tier defaults), §15 (shop state matrix), §16 (account recovery) and DECISIONS "Plan v4 defaults". Every "default — client to confirm" item is a question.
2. Tell Claude the changes before P1 starts.

### H-32 — `.env.local` database roles (P0-20), each laptop
1. Open `.env.local` in your editor (not in a chat).
2. Replace the `DATABASE_URL=` line and add two lines, exactly as in `.env.example`:
   `DATABASE_URL=postgres://moz_app:moz_app@localhost:5432/moz`
   `DATABASE_URL_AUTH=postgres://moz_auth:moz_auth@localhost:5432/moz`
   `DATABASE_URL_WORKER=postgres://moz_worker:moz_worker@localhost:5432/moz`
   Keep `DATABASE_URL_MIGRATIONS` and `DATABASE_URL_TEST` on `moz:moz` (the owner). These are local Docker passwords only.
   **Windows laptop, 11 Nov:** these two lines are missing there. Add, exactly as in `.env.example`:
   `DATABASE_URL_MIGRATIONS=postgres://moz:moz@localhost:5432/moz`
   `DATABASE_URL_TEST=postgres://moz:moz@localhost:5432/moz_test`
   (Until then Claude sets the two values in the shell for each command; the local database is already migrated to 0013.)
3. `pnpm services:up`, then `pnpm db:reset` (a local 0009 applied before the final version must be replaced) — or `pnpm db:migrate` on a database that never had 0009.
4. `pnpm dev` starts; if it prints `[boot] refusing to start: DATABASE_URL…`, a line is still on the old value.
5. Mac only (found 10 Nov): two leftover test workers may still be running — `ps aux | grep src/worker/index` — stop them with `kill <pid>` (they were started by the integration tests, not by you).
6. Tell Claude "H-32 done" (per laptop).

### H-31 — Renovate GitHub App
1. Open https://github.com/apps/renovate → **Install** (or **Configure** if it is already on the account).
2. Choose **Only select repositories** → `weddydev/moz-reward` → **Install**.
3. If Renovate opens an onboarding PR, close it without merging (`renovate.json` is in the repo once P0-14 is on main).
4. Tell Claude "H-31 done". In `free` mode nothing auto-merges: a developer merges a Renovate PR after its CI is green.

### H-34 — Sentry (free Developer plan)
1. Sign up at https://sentry.io with the shared developer email (one owner; free plan has one user).
2. Create organisation `moz-rewards`, project platform **Next.js**, name `moz-rewards`.
3. Settings → Projects → moz-rewards → Client Keys: copy the **DSN** (not secret, but keep it out of the repo) into GitHub secrets as `SENTRY_DSN_STAGING` (and later `SENTRY_DSN_PRODUCTION`).
4. Alerts → Create alert → Issues → "A new issue is created" → action: email the owner. In the owner's mailbox add a forwarding rule for mail from sentry.io to the second developer.
5. Settings → Subscription: leave on the free **Developer** plan (no pay-as-you-go budget, no card). When the 14-day trial ends, choose Developer / Downgrade, never a paid plan (H-48 step 0). Tell Claude "H-34 done".
- **Don't run Sentry's setup wizard (`npx @sentry/wizard`) in the repo**: P0-13 already wires Sentry (own tunnel, scrubbing, CSP). It ran once on 11 Nov 2026 21:29 (Syedbadeshah76's laptop); its output is parked on the local, unpushed branch `local/sentry-wizard`. The org/project it used were `mozereward` / `mozrewards`: tell Claude the final slugs. It also left `.env.sentry-build-plugin` (git-ignored) holding a Sentry **auth token**: keep it out of chat; if source-map upload is wanted later, that token goes into GitHub secrets (P0-15), otherwise revoke it in Sentry → Settings → Auth Tokens.

### H-36 — Demo accounts on staging (P0-16)
1. Choose one mailbox both developers can read (no `+` in it), e.g. a shared team address. Gmail, Google Workspace, Outlook and Fastmail all deliver `name+anything@…` to `name@…`; check yours does.
2. GitHub → repo → Settings → Secrets and variables → Actions → New repository secret: `DEMO_EMAIL_BASE_STAGING` = that address. Tell Claude "H-36 step 2 done".
3. After the first staging deploy (P0-15), SSH to the VPS and run the `demo:credentials` command (P0-15 writes the exact line into RUNBOOK). Run it in your own terminal, never through Claude.
4. Copy the whole output into the password manager entry "Moz Rewards staging demo accounts". Do not paste it into chat, email or a ticket.
5. In your authenticator app add the six accounts (staff, owner, four admins) using each "TOTP key" (or the TOTP URI as a QR code). Both developers can add the same keys.
6. The weekly reset keeps the same passwords and keys, so this is done once. They change only if the staging `BLIND_INDEX_KEY` is rotated: then repeat steps 3–5.
7. Locally nothing is needed: `pnpm demo:credentials` shows your laptop's own demo sign-in details and `pnpm demo:credentials --codes` the current codes.

### H-16 — Reference images (done; kept for reference)
Images live in `design/reference/desktop-view/` and `mobile-view/`.

### H-37 — Sound and haptics listen check (P0-11; done 3 Dec 2026)
1. Run `pnpm dev` and open `http://localhost:3000/dev/motion` on desktop Chrome (staging URL `/dev/motion` once P0-15 is live, for the phones).
2. Scroll to "Sound and haptics". Press each "Play …" button: `credit` (two rising notes), `reward` (three-note arpeggio), `tick` (one short blip), `arrival` (a soft swell). They should be quiet, warm and short; nothing harsh or game-like.
3. On the iPhone (the important one: audio unlock on iOS can only be proven on a real device): reload the page, tap once anywhere that is not a button, then press "Play credit": the very first press must produce sound (ring switch on, volume up). Then lock the phone for a minute, unlock, press "Play tick": it must sound on the first or second press, and never as a burst of several sounds at once; the "Vibrate" buttons say "No vibration" (expected: iPhone has none for web pages).
4. On the Android phone: the "Vibrate" buttons buzz (short press, double pulse for credit, longer pattern for reward).
5. Switch "Sounds and haptics" off: every button stays silent and still. Switch it on again: they work.
6. Tell Claude anything that sounds wrong (which sound, which device, too loud / too sharp / too long).

### H-58 — Night mode setup (no longer needed, PX-02)
**Night mode setup: Mac done 3 Dec (folder trusted, checked in `~/.claude.json`); WSL laptop open** (`docs/plans/night-mode.md` §8). **WSL laptop, once:** in a WSL terminal `cd` into the repo, run `claude` (or the CLI bundled with the VS Code server extension), log in if asked, accept the "trust this folder" dialog, `/exit` (KI-139); Windows power plan "never sleep when plugged in". **Each night (either laptop):** charger in, lid open, Docker running, `git switch main && git pull`, `pnpm night` in a terminal; don't use Claude on this repo while it runs.

### H-63 — Anthropic API key (AI review help) — never followed (dropped 5 Dec 2026)
Your part only (Claude does the rest):
1. console.anthropic.com → sign up with the business (organisation) details → accept the Commercial Terms; Anthropic's Data Processing Addendum is part of them: download a copy into the password manager (COMPLIANCE §2.3).
2. Billing → add a card → set a **monthly spend limit** (e.g. £20; our app also stops at £2 a day).
3. API keys → create two keys, "moz-staging" and "moz-production"; save both in the password manager.
4. Tell Claude "H-63 done". **Claude's part:** sets them as GitHub secrets `AI_API_KEY_STAGING` / `AI_API_KEY_PRODUCTION` from a local file you create (never shown), deploys staging, runs the live smoke, and turns the feature on in staging from the admin card. Production stays off until launch (P5).

### H-70 (as written)
| H-70 | 🟠 | **Sentry: no new errors for the P3-D close release** (as H-69): **ready now**: open Sentry, filter environment `staging`, release **`a4c5c7fe`** (deployed 7 Dec ~21:00 IST; the P3-D close merge `c8cc766d` + the P3 followups merge `42972c4c`; staging smoke passed 21:08), and tell Claude "no new errors" or what you see. | Before P3-D is ticked | Sub-phase close evidence (TESTING §4: no new Sentry errors in the release); Claude has no Sentry login | 3 min |

### H-69 (as written)
| H-69 | 🟠 | **Sentry: no new errors for the P3-C close release** (as H-81/H-86): open Sentry, filter environment `staging`, release `4f169229` (deployed 6 Dec ~13:05 UTC), and tell Claude "no new errors" or what you see. | Before P3-C is ticked | Sub-phase close evidence (TESTING §4: no new Sentry errors in the release); Claude has no Sentry login | 3 min |
