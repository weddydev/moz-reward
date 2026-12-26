# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. The long version up to 27 Dec, word for word: `progress/archive/PROGRESS_2026-12-27.md` (look there for older hand-over notes, parked items and evidence)._

## Baton
Baton: parallel mode (progress/PARALLEL.md), since 2026-12-23 00:26 IST (human talha.syed)

## Go live: 0 of 8 points done
The one list is `docs/plans/go-live.md`; nothing else is started until production is live (human talha.syed, 27 Dec 2026). How we work: CLAUDE.md "Lean process".

## Handoff note
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src`. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. New routes → run `tsx scripts/route-patterns.ts`. New outside hosts → map them in `src/lib/compliance/processor-register.test.ts` + the register. Staging SSH as `talha@<VPS_HOST>` (key works; never guess a user, KI-132). Every production or host step runs inside `pnpm parallel staging freeze`. Don't push while a gate's int or E2E step runs on this laptop. A `wip/*` push runs `pnpm check` in the hook (~3–5 min): run it in the background.

### Lane A · talha.syed
- **Last updated:** 2026-12-27 00:39 IST, talha.syed (process changes with talha.syed)
- **Now:** `wip/process-lean` (`../moz-process`): CI on main skips repeated tests, a hook warns at 150k tokens, new rules. Then its first release is watched: main CI must skip the test jobs, staging must deploy.
- **Next (exact):** point 1, `fu-A-pwreset` (`wip/fu-A-pwreset` `6b7390616`, `../moz-pwreset`): reset mail through Resend only, test first ("Resend fails → nothing goes through Brevo"; DECISIONS 25 Dec, T-35, C-326); rebase (conflicts in `drizzle/meta/0157_snapshot.json`, `0158_snapshot.json`, `_journal.json`, FOLLOWUPS), `pnpm parallel:migrations`, `pnpm db:reset`; security look at that change; CI; land. Then point 2, `wip/P5-12` `f562e0b80` (`../moz-p512host`; six files conflict): rebase and CI, but land it only in the server session of point 5, after `harden.sh` (else every staging deploy stops red at the env step).
- **Server session (point 5):** `docs/plans/fu-A-p512host.md` §2b: `harden.sh`, `sudo moz-backup wal-on staging`, `backup:verify --wal`, then release 1, the hostname, release 2 (443 dropped). With talha.syed, a freeze, a quiet hour.
- **NOT VERIFIED on staging, all signed in (H-142 covers them):** a visit with a receipt photo, a postcode in Settings, `/admin/content` switches, a happy-hour card at a shop outside the UK, a long shop name on `/offers`, a team invite mail.
- **Website (24 Dec, about 13:05):** talha.syed's other Claude session builds the marketing site for `mozrewards.com`; it got a read-only fact sheet. **Installed and live since 24 Dec 10:05 UTC (talha.syed's word):** Compose project `moz-website` in `/srv/moz-website` (v1.0.0; web, its own Postgres, its own tunnel; no port published; limits 1.6 GB together), CMS on `cms.mozrewards.com` behind Cloudflare Access, nightly encrypted backup 03:15 UTC (`/etc/cron.d/moz-website`, log tag `moz-website-backup`; **kept on this VPS only until `BACKUP_REMOTE` is set**). Never the product's Caddy; staging unchanged. Offline: `docker compose --env-file server.env --profile live stop tunnel` in that folder. Any further command on the VPS needs talha.syed's yes, a quiet hour and a freeze. `send.mail.mozrewards.com` points to `send.forge.rmta.net`, which our docs don't name: talha.syed was asked to compare it with Resend. A second set of read-only questions was answered about 13:35 (24 Dec): the site must not say "verified visits only" (a member can rate without an approved visit).
- **Free worktrees (landed, nothing unsaved):** `moz-demofix`, `moz-demofix-offers`, `moz-p514db`, `moz-p514low`, `moz-p514tools`, `moz-p514ui`, `moz-p514visual`, `moz-c313`, `moz-c231`, `moz-p511prep`, `moz-signin`, `moz-p6low3`, `moz-p511low2`, `moz-p512fix2`, `moz-caddykeep`. The main checkout `moz-reward` sits on `wip/fu-A-p512k`, HEAD `8583a30` (all on main; its only untracked file, "Motion Design Skill.zip", is talha.syed's: leave it).

### Lane B · Badshah
- **Last updated:** 2026-12-25 22:41 IST, Badshah (**stopped on Badshah's word; nothing half-done, no claim, no unlanded branch, nothing running**)
- **Landed as one merge (`d301c9b9` of `4c6258cf`, CI 51811465142 green, gate PASS):** `fu-B-backuptty` (KI-398: a restore asks for the passphrase on the real terminal), `fu-B-pd09` (option A; the new check passed 15 of 15 on both tiers, run 51805659743), `fu-B-flakes7`, `fu-B-p513tail` (Bubblewrap's packages locked). No app code, no migration. On staging and checked 22:41: main CI 51816214912 green, Deploy 51819177405 success; health ok, 34 addresses answer as before it, `/market` listings and three demo shop pages open. NOT VERIFIED: signed-in pages, Sentry (Badshah).
- **Next (exact):** (1) read SIGNALS: talha.syed is agreeing a new plan with lane A's Claude (row 25 Dec 19:50). Until it comes: no production deploy, no staging Tunnel move, nothing new that depends on the plan. (2) Read talha.syed's answers in HUMAN_TASKS "Questions for talha.syed" and act on them. (3) H-141 with Badshah, step by step, when Badshah wants. (4) Left of `fu-B-p513tail`: the OSV scan of `twa/tools/package-lock.json` (needs lane A's lock on the workflows); the map tiles line in the Privacy Policy goes with the client's company details (H-101). `~/moz-reward` sits on `wip/fu-B-backuptty` (all on main): branch from origin/main. Our KI numbers are used up: KI-400 to 499 are announced (signal 25 Dec), put them in PARALLEL.md's Lanes table before the first use.
- **Human tasks, 25 Dec (details in each HUMAN_TASKS row):** set by Badshah and checked by Claude, live check on production pending: H-110, H-117, H-118, H-119, H-139. H-116: Resend off; Brevo has no off switch, its support is asked, reset mail through Resend only until then (DECISIONS, T-35, C-326; the change is lane A's on `fu-A-pwreset`). **The client message is sent (16:58):** H-12, H-101, H-59, H-77, H-99 and H-126 (3) wait for the client's answer; H-126 (1) and (4) are decided (C-327). **H-127 done: TalkBack passes, C-318 closed.** **Sentry clean 25 Dec 16:57** (Badshah's screenshot: project mozrewards, staging, last 24 h, no unresolved issue; covers the releases since 24 Dec 16:57). **H-115 done 16:56: all five passed on Android Chrome.** One small change on the Cloudflare login is asked of talha.syed directly. **17 open questions are asked of talha.syed (they have them since 19:35) (HUMAN_TASKS "Questions for talha.syed", SIGNALS 19:05): at each `/resume` read the answers and act on them.** **H-29 done 18:35: staging's newest backup restores from R2, every check passes.** **New: H-141 (🔴, about 25 min, not urgent tonight): production's photo storage and Sentry key.** After the next staging Deploy: one real email through Brevo from the VPS (FOLLOWUPS); the VPS key must be loaded again first (H-137's command, Badshah's passphrase).
- **Awaiting human:** lane A's 13:25 landing is on staging (Deploy 51546024160, 30 paths as before); its signed-in pages (`/admin/content` switches, dashboard, feedback, staff, suggestions, shop page, wallet dates) and Sentry NOT VERIFIED. The same for its 17:51 landing `fu-A-privacy`: a visit with a receipt photo, a postcode in Settings, Sentry. Badshah also decides whether the staging login is rotated (H-53): a check printed it in a local session on 24 Dec; not in the repo.
- **P5-13 is not ticked, claim released:** step C waits for P5-12 F–L and P5-11, step D for the private-repo decision, then step E. Criterion 2 is met (H-24 item 4 confirmed by Badshah, 23 Dec). Its branch `wip/P5-13`, HEAD `e72a8401`, is all on main.
- **With Badshah since 25 Dec (was talha.syed):** H-99 (tell the client that the UK demo shops start fresh; **decided by Badshah 23 Dec**, DECISIONS; then the shop-move tool is removed, T-34). Scratch remote branches `wip/dbg-c114-1`, `-2`, `wip/dbg-wallet-before` and `wip/dbg-wallet-older` can go (deleting is Badshah's).
- **H-105, first half done (15:33):** the seven generated production secrets are in GitHub's secrets and the password manager; the file is deleted. Open: the break-glass admin (needs production running and a mailbox).
- Older landings of lane B (23 to 25 Dec, all on staging and checked) are in SESSION_LOG. Sentry was clean on 25 Dec 16:57. Open in Sentry: MOZREWARDS-T "Invalid origin" can be resolved (our own check, FOLLOWUPS). No real export with the P6-01 tool, dry runs included, before H-23 item 6. C-324 stays open (CARRIED_LATER).

## Status
- **Phase:** P6 (production and launch) is current; the open tasks are P5-11 to P5-14 and P6-01 (`docs/PHASES.md`). P0 to P4, PD, P5-A to P5-C, DR and DI are closed.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging is live and used by shop owners. Production isn't deployed; its address will be `app.mozrewards.com`.

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |

## Blockers
- Human: H-141 and H-142 (Badshah), the order is at the top of HUMAN_TASKS.

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Follow-ups
In `progress/FOLLOWUPS.md`; only the lines named in `docs/plans/go-live.md` count before production is live.
