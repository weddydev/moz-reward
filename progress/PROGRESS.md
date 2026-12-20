# PROGRESS — read this first every session

_Current state only, ≤ 120 lines. History goes to SESSION_LOG.md. AUDIT.md is frozen history (open items live here)._

## Baton
Baton: Badshah, since 2026-12-20 14:32 IST (demo human tasks first: H-106 → H-131 → H-130 → H-132)

## Handoff note
_Serial mode since 17 Dec (DR-01). **Handed to Badshah 20 Dec (human talha.syed): Badshah's Claude continues DR on his old laptop (he has it back; DECISIONS 20 Dec, reverses 18 Dec's "human tasks only").** Demo with shop owners on **21 Dec 2026**, on staging._
- **Handed over by:** talha.syed, 2026-12-20 13:24 IST. **Last updated:** 2026-12-20 13:24 IST, talha.syed (handoff to Badshah)
- **Order of work (human 20 Dec):** **(A) Badshah does the demo's human tasks first:** H-106 (**done 20 Dec 14:37 IST**: Badshah is admin Owner with a passkey) → H-131 (**done 20 Dec 14:41 IST**: no Closed badge, Market fine) → H-130 (test application, ~20 min) → H-132 (send the client message by 21 Dec). **(B) Badshah's Claude makes the demo ready** (below). **(C) Then the rest of the human tasks** (HUMAN_TASKS.md, open list).
- **(B) Claude's next steps (exact):** (1) `/resume` on the old laptop: it checks the repo, `pnpm install`, services, `pnpm db:migrate` (the laptop was away since ~17 Dec: many commits). (2) **C-321 / T-25 (due 20 Dec):** 3 CC0 photos each for "Roof bars for a family hatchback" and "Garden tools bundle": Openverse API (`https://api.openverse.org/v1/images/?q=<words>&license=cc0&source=rawpixel,stocksnap&page_size=12`; anonymous; ≤ 100/min, a burst got talha.syed's Mac a 24 h block, so one query per listing), download `url`, sharp resize ≤ 1200 px, JPEG ≤ 190 KB (sharp drops Exif), names `roof-bars-1..3.jpg`, `garden-tools-1..3.jpg` in `src/server/db/seed-assets/listings/`, entries in `sources.json` (page = `foreign_landing_url`, photographer = `creator` or the source, licence `CC0`, fetched date); look at them (no faces, no brand logos); remove the `pending` set in `src/server/db/demo-photo-sources.test.ts`; close T-25 (TEMPORARY Resolved) and C-321; branch `wip/DR-04-photos-2`, `gate:task`, push, green CI, fast-forward main; the next Deploy adds them (log line "N listing photos"); check `/market` at 390/1440. (3) **Tick DR-04** (H-131 done 14:41: both fixes look right; roof bars + garden tools still to be seen on /market after C-321) (fix 1 `42c1565a` no "Closed" badge without hours; fix 2 the photos) and C-321 is closed. (4) **Tick DR-05** after H-130 (Claude then checks the test shop's plan Monthly / expiry 31 Mar 2027 in admin → Shops with Badshah, or read-only SQL once H-133 is done) and H-132 (the human's word that the message was sent). (5) **DR closed** = the human's word that the demo was handed over; then P6 starts (old P5 work; PHASES.md, `docs/phases/P5.md` IDs kept). Anything a shop owner reports in the demo → DR-04 rules (test first, gate, CI, Deploy).
- **Done (DR so far):** DR-01, DR-02 (17–18 Dec), **DR-03 ticked 18 Dec** (talha.syed walked DEMO_WALK_GUIDE Parts A + B, no issues; Sentry clean; Claude's staging smoke + Chromium/WebKit browser sweep). **DR-04:** fix 1 `42c1565a` (no "Closed" badge on a shop page without hours; CI 50249310171, Deploy 50256760347); fix 2 Market photos `e1c40be0` (24 CC0 photos, 8 listings × 3; CI 50272782006 + main 50277644373; Deploy 50281990890 seeded 24, DB 8 × 3, `/market` checked). **DR-05:** `docs/DEMO_SHOP_GUIDE.md` (for shop owners) and `docs/DEMO_HANDOVER.md` (§1 client message, §2 approval values: Monthly, expires 31 Mar 2027, £0.01 Other "Demo – no charge", since activation needs ≥ 1p and mails an invoice).
- **Tested:** `gate:task` PASS on `e1c40be0` (= main's code now; unit 5911, int 8428, e2e DR-04 3/0); main CI 50277644373 green; Scheduled 50464529100 green on `645ef75e`; staging Deploy 50281990890 success (attempt 2; attempt 1 ssh timeout, KI-252).
- **Not yet tested (DR):** the real onboarding flow end to end on staging (H-130: apply → approve → owner emails → owner sign-in → QR print); roof bars + garden tools photos (C-321); an iPhone walk (talha.syed's walk device not stated).
- **Open question for the human:** close the 2 leftover active test shops on staging (`rehearsal-cafe-one` S9P63H, `shop1` V3K9GS "testing shop 1")? Not on public pages; untouched. Claude's default if no answer: leave them. **Asked in H-131 (20 Dec), not answered: left.**
- **Parked:** **P6 (old P5-12 items):** (1) **~16:45 IST:** `curl -sI https://cdn-staging.mozrewards.com/public/listings/01a28344-c02d-70bd-a8bd-27d332c8fe43/59042184f7e06713-aw_640_1200-640.webp` → 404/MISS proves edge TTL ≤ 2 h (cached ~14:43); still 200 HIT → C-217 fails: decision (purge on withdraw with a Cache Purge token, or a cache rule for `public/listings/*`), Decision needed to the human. Then settle FOLLOWUPS `[P4-01 F]`. (2) CI 50021555355 on `wip/P5-12` `0040c864` green → land (slot), then inside a staging freeze install `infra/` via `harden.sh` and `sudo moz-backup run staging` → journal "bucket lock on staging/wal/ holds"; check `pg_stat_archiver` still advancing → close T-22, tick C-232. (3) After Deploy of `379d8659`: re-shoot the System page route table at 320 on staging (admin owner). (4) H-113 answer → C-127. Then F (H-110), G, I (cdn cache rule), J (C-228 needs H-104), K, L. · no lane B branch. P5-12 (claim and its two workflow locks still listed in PARALLEL.md; steps F–L, C-217 edge check, WAL lock proof on the host, C-127 now answered by H-113). nothing uncommitted. **`wip/P5-12` `0040c864` LANDED** (merge `3573326b`, CI 50021555355 green, 15:31; landed just before lane A read DR.md, which planned to park it: it changes only `infra/host/moz-backup`, its tests and docs, and the staging host runs it only after `harden.sh`). P5-12 itself is **parked for P6** (claim P5-12 to release with DR-01; steps F–L, C-217 edge check, WAL lock proof on the host, C-127/H-113 left). `wip/claude-tidy` `68f48e1e` (human review), `wip/fu-A-codeql` `47541153` (parked). Worktrees `../moz-main-A`, `../moz-tidy`. Locks: `.github/workflows/deploy.yml`, `scheduled.yml` (release with DR-01). Staging open.
- **Not yet tested (from lane A):** CI 50021555355 (NOT VERIFIED); main CI 50020654353 + its Deploy; the WAL lock on staging with the real `moz-backup` (refused delete under `staging/wal/`, archiving continues); C-217 edge expiry (2 h check), C-217 expiry/admin-block paths on staging (int tests only); `backup:verify` from R2 (talha + restore token); C-127 (H-113). Carried: Lighthouse 37 routes, KI-265, ZAP Mon 21 Dec, SBOM, k6 launch tier, rollback rehearsal, test:live, C-221–C-226.
- **Not yet tested (from lane B):** a page with no browser at all (WebView) in the Android app (only possible on production); P5-03: a real iPhone; P5-02: a real iPhone's storage eviction; the sweep's limits (contrast on gradients and images, a screen reader); step B's keyboard spec skips WebKit; its JS budgets and Lighthouse not measured yet. The `@visual` token page baseline; the star rating parity flake (FOLLOWUPS).
- **Watch:** Times: `TZ=Asia/Kolkata date`, never guessed. zsh: quote `"origin/x:path"` refs and never `$B:src`. `pnpm parallel claim` refuses ad-hoc items (FOLLOWUPS). Cross-lane: `progress/SIGNALS.md`; never wait on lane B. New routes → run `tsx scripts/route-patterns.ts`. New outside hosts → map them in `src/lib/compliance/processor-register.test.ts` + the register. Staging SSH as `talha@<VPS_HOST>` (key works; never guess a user, KI-132). Every production or host step runs inside `pnpm parallel staging freeze`. Don't push while a gate's int or E2E step runs on this laptop. A `wip/*` push runs `pnpm check` in the hook (~3–5 min): run it in the background.
- **Watch (Badshah's laptop, 20 Dec):** the old laptop is back (human 20 Dec); its repo state since ~17 Dec is unknown: `/resume` from a clean main, never build on a stale copy (`git status`, `git fetch`, compare). Staging is open (no basic auth since DR-02; the staging-auth file isn't needed). **SSH to the VPS:** on 18 Dec Badshah's WSL had only the `badeshah-wsl` key, which the VPS refuses (H-133): until then, staging DB reads and host steps aren't possible from his laptop; Deploys still run through GitHub Actions. **Never `pnpm demo:credentials` for staging in a Claude session** (DR-02 M3). Never `db:seed --reset` on staging until P6. **Never symlink node_modules into a worktree** (KI-145).

## Status
- **Phase:** **DR — Demo release (by 21 Dec) is current**, then P6 (the open P5 work). P5-A closed 17 Dec, P5-B 15 Dec; P4 closed 14 Dec. History: **P2 — Shop operations, onboarding, admin closed 9 Dec** (lane B; Claude signed off, `docs/evidence/P2-close.md`). P3 closed. P1 — Core loyalty **closed 27 Nov** (human; demo walkthrough H-55 and side-by-side H-54 with the human). PD closed 25 Nov. P0 closed 17 Nov (human).
- **Current sub-phase:** **P2-B · Onboarding and billing closed 3 Dec** (lane A); **P2-C closed 6 Dec** (lane B). **P3-C closed 6 Dec** (lane A). **P2-A closed 2 Dec.** **P1 closed 27 Nov** (P1-18 closed fast 27 Nov; P1-D, P1-C 26–27 Nov; P1-B 25 Nov). PD-C closed 25 Nov.
- **GITHUB_MODE:** `free` (H-25, 9 Nov; ENGINEERING §16).
- **Target:** none: no deadline (human, 20 Nov 2026; CLAUDE.md "Pace").
- **Last updated:** 2026-12-20 14:41 IST, Badshah (H-131 done; next H-130)
- **Staging and production:** one Hostinger VPS 72.61.17.208; staging live since 15 Nov (origin lock via Cloudflare proxy + firewall + AOP until launch, T-5). Production not deployed.

## Now
- **Serial mode** (parallel mode 3–17 Dec 2026). **Phase DR** (demo release by 21 Dec) runs first: `docs/phases/DR.md`.
- **P2-B:** P2-11 closed 2 Dec (email registry + budget); P2-08 closed 2 Dec (`/join`, applications, public outbox job). P2-09 closed 3 Dec (applications, activation, payments, invoices). **P2-10 closed 3 Dec** (plan state machine, 07:00 job + reminders, server walls, dated banners, read-only lock, J11; `5aed8b7`); the P2-B close next (lane A).
- **P2-A closed 2 Dec** (P2-01..P2-07; close: reviews, staging smoke, QA, design review, code review M1 + M2 fixed).
- **P1-D:** P1-14 closed 26 Nov (member QR, offline card); P1-15 closed 27 Nov (celebrations; C-86 fixed); P1-16 closed 27 Nov (rewards ready lists, redeem codes as HMAC, staff confirm on Requests, guessing budget, reward validity); P1-17 closed 27 Nov (nightly integrity reconciliation, admin trigger). **P1-D closed 27 Nov.** **P1-18 closed fast 27 Nov** (human).
- **P1-C:** closed 26 Nov (P1-10..P1-13, P1-19, the close; C-95 SSE through Cloudflare + Caddy verified on staging).
- **Staging live** (release `4a1a912` since 26 Nov, `c12dfc8` next once main's CI is green, P1-C close; real Sentry DSN verified 22 Nov; backups on: nightly dump, WAL, weekly base, drill): every release runs the demo sign-in check; weekly demo reset timer; auth-gated curls in deploy.yml. Demo guide `docs/DEMO_GUIDE.md`. Deploys succeed again (H-48 DSN real).
- **P1-B:** closed 25 Nov (P1-05..P1-09 + the close: reviews, QA fixes, Wallet header, H-49).
- **PD (Molten design):** PD-A closed 22 Nov; PD-B closed 23 Nov; **PD-C closed 25 Nov** (PD-11 closed fast, human; leftovers C-78, C-79, C-83 → P1-18, C-84, C-85 → P1-B close).

## Next (top 3)
1. Badshah: H-106 (done 14:37) → H-131 (done 14:41) → H-130 → H-132 (the demo's human tasks, 21 Dec).
2. Badshah's Claude: C-321 photos (roof bars, garden tools), then tick DR-04 and DR-05.
3. DR closed on the human's word; then P6.

## CARRIED (a task can't be ticked while a row targets it)
Rows that target P2–P5 live in `progress/CARRIED_LATER.md` (moved 23 Nov 2026, human-approved, to keep this file light): read it at every phase close and when a P2–P5 task starts, and move a phase's rows back here when that phase starts. The same rule applies there: a task can't be ticked while a row targets it.
| ID | From | To | Criterion | Proof |
|---|---|---|---|---|
| C-321 | DR-04 photos (18 Dec) | DR-04 | Roof bars + garden tools get 3 CC0 photos each; T-25's `pending` set removed | `demo-photo-sources.test.ts` green without `pending`; `/market` cards on staging |
| C-39 | P0-10 review | first P1 task that puts a menu, select or popover inside a Modal/SidePanel/BottomSheet | `Popover` portals to `<body>`, so inside a `showModal()` dialog it renders under the top layer and is inert: portal into the open dialog (or the top layer) and re-check placement | E2E: popover opened inside a modal is visible and clickable |

## Blockers
- Human: none blocking; new 🟢 H-57 (plan prices). (H-48 human part done; staging deploys again). Now: H-45 (UptimeRobot staging monitors, after the `e9aa786` deploy), H-42 tail (delete the old `moz-backups` B2 key). Needed later: at the P0 close H-29 (`backup:verify`), H-13 (real devices), H-23 (drafts to the solicitor), H-14 (send demo notes).
- Technical: C-40, C-79 / T-7, C-83 / T-9, C-105 / T-12, C-106 and C-111 now block P2-16 (P1-18 fast close, human 27 Nov). Known risk: wal-g `wal-push` hangs without `ca-certificates` in the Postgres image (wal-g #2550).

## Map of the codebase
In **`progress/MAP.md`** (read when you need to locate code; add new important paths there).

## Last verified (3 Dec 2026)
_Latest evidence only (≤ 5 lines); older lines move to SESSION_LOG._
- 3 Dec: P2-10 CI 47052792456 green on `41e16ae` (perf job re-run once, KI-48); `gate:task` PASS (unit 2979, int 3004, e2e J11 3/0 Linux Chromium); J11 2/2 chromium + desktop1440; banners at 320/390/1440 inspected; landed as `5aed8b7`.
- 3 Dec: PX-01 parallel mode: CI 47039235396 green on `60e7527`; `gate:task` PASS (unit 2863, int 2983, build, SAST); renumber rehearsal (0056 clash → 0057, lint red→green, chain intact, no-op re-run) and claim race on a local bare repo verified; landed as `845acee`.
- 3 Dec: main CI 47016990769 green on `4e424f7` (P2-09); staging Deploy 47020485366 of `6527045` success (migrations 0053–0055 on staging).
- 3 Dec: P2-09 CI 46986488209 green on `e6c3a91` (every job that ran; image build skipped on wip); `gate:task` PASS (unit 2822, int 2983, e2e 15/0); landed as `4e424f7`.
- 3 Dec: main CI 46955920820 green on `6c41197` (deploy-resolve + night-mode landed); staging Deploy 46959439877 success via the workflow_run fix (KI-138 verified), health/live 200.

## Follow-ups (LOW)
In **`progress/FOLLOWUPS.md`** (read when the owner task starts and at every sub-phase close).

## Open questions / assumptions
- Launch-tier numbers await the client's written confirmation (H-21). Loyalty defaults pending H-22.
- Not yet tested: passkey sign-in (real device), real email provider (keys set; first send on staging, P0-15).
