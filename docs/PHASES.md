# Delivery phases — task index

This file is the **checklist** and the tracker: **"Where we are now"** below shows the current state, the phases after it hold every task. The detail for every task (read list, build notes, acceptance criteria, edge cases, tests, verification) lives in `docs/phases/<phase>.md`. Always open the phase file section for the task you are doing.

Rules (gates are defined once, in TESTING §4):
- Tick `- [x]` only when every acceptance criterion and incoming CARRIED row has evidence from the session (ENGINEERING.md §1), with ≤ 5 evidence lines in SESSION_LOG.md in the same commit.
- **Task:** `pnpm gate:task` (fast: check, integration, production build, the task's E2E on the production build); `security-reviewer` on security-relevant task diffs.
- **Push:** CI runs the full suite on two Chromium projects within the free Actions budget; twice weekly all 5 projects + k6 smoke, weekly ZAP baseline (TESTING §4).
- **Sub-phase:** `/subphase-complete` is light — CI green, staging smoke, Sentry, reviews of unreviewed commits, scoped QA if screens changed. No gate may be "pending".
- **Phase:** `/phase-complete` is the one heavy gate (`pnpm gate:phase`) + DoD + demo; the phase's hardening task is that same run.
- **Phase start:** a brief review fills missing Edge cases / measurable Acceptance criteria in the phase file before its first task.
- No dates and no deadline (human, 20 Nov 2026; CLAUDE.md "Pace"), except the **demo release by 21 Dec 2026** (phase DR, human 17 Dec 2026).
- **Order (human, 20 Nov 2026):** phase **PD (Molten design)** runs first, before every other open task; then the P1-B close and P1-10 onward.

## Where we are now

**Updated: 3 Jan 2027, 01:45 IST, lane A.** One list, in order. Both Claudes name the code of the step they work on, here and in every message. Extra work is written under the step it belongs to. (Form: talha.syed, 2 Jan 2027. The long version until today: `progress/archive/PHASES_tracker_to_2027-01-02.md`.)

✅ done · 🔵 in work now · ⏳ waits for somebody · ⬜ next. **A** = talha.syed's Claude, **B** = Badshah's Claude. Times are our estimate for today, if nothing turns red.

### 1. Right now

| Who | Step | What exactly | Done about |
|---|---|---|---|
| Badshah, B | **P5-12 G**, 7.8 | The emergency admin works (signed in 19:07), Badshah is an admin owner on production since 19:11; talha.syed's invite is sent (19:21), to be accepted | when Badshah can |
| talha.syed, A | **P5-14 c** | The five-browser run ended 01:28: 3988 tests passed, 1 failed. It is a small fault of the app: a link pasted on the admin's Moderation page before the page is ready is lost. **talha.syed decides: fix it before `v0.1.6` (advised) or accept it.** Lane A has stopped until then | fix and a new run: 2 to 3 hours after the yes |
| Badshah, B | Human tasks only, until Tue 5 Jan (talha.syed) | H-104, H-78, H-156, H-150, the visitors run, the phone sitting when it is free; all other work of lane B rests | 5 Jan |
| A | After `v0.1.6` | The first fix release is **built and reviewed**, its full tests are to come: scanner error, browser icon, start page with links, the error-allowance warning (due 9 Jan), small fixes | next session |
| A | Before the launch | Built, to be tested: the button with which a shop takes back a wrong award, no gap during an update, one deploy key per environment, the switch to Mailjet, the change of a staging key; the sign-in secret's change is at step 1 of 4. Lane A has stopped for today | next sessions |
| A | **P5-14** | The demo video's script: all ten scenes written, never run; filming when the Mac is free | next session |
| Badshah, B | **P5-12 K** | The trial run passed (rebuilt in 22 minutes, 31 seconds of data lost); now the real one: 5 minutes of Badshah, then 40 alone (H-156) | today |
| B, Badshah | **P5-12 J** | Security scan signed in as customer, then owner (H-78): not scanned yet, starts again on 3 Jan. Key change (H-104) waits for the old key from talha.syed | 3 Jan |

### 2. What is left to close phase 5, in order

| # | Code | Step | State | Who | When |
|---|---|---|---|---|---|
| 1 | P5-12 G, 7.7 | Production opens to the private list | ✅ open since 12:31 (`v0.1.5`) | A | done |
| 2 | P5-12 F | Proof that strangers stay out | ✅ two email addresses and one Google account refused, 13:08 | A, talha.syed | done |
| 3 | P5-12 G, 7.8 | Emergency admin, and both real admins invited | 🔵 the emergency admin signed in 19:07 (audit log; its alert mail left at once), Badshah invited 19:09, accepted 19:11, signed in 19:12 and added a passkey 19:13; talha.syed's invite sent 19:21 (valid until 5 Jan, 19:21); left: talha.syed accepts it, then the laptop's copy of the login is deleted | Badshah, B | today |
| 4 | P5-12 I, 7.9 | Uptime monitors on both phones, every alert seen once (H-158) | 🔵 production's monitors run since 19:44, all green (`ready`, `worker`, keyword on `live`, and the start page; Badshah's screenshot); left: talha.syed's phone in the UptimeRobot app, and one "down" and "up" seen on both phones | Badshah, talha.syed, B | today |
| 5 | P5-11 | Phone checks on production, one sitting of 45 min; iPhone if possible | ⬜ after 3 | Badshah | today |
| 6 | P5-14 a | Last code release of both lanes, **then no more code changes** | ✅ live on staging 13:25 (B) and 14:19 (A) | A, B | done |
| 7 | P5-14 b | Full test run in five browsers (45 min) | ✅ every test passed; one needed a second try: the test machine was slow, no fault of the app found, the test is corrected | A | done |
| 8 | P5-14 c | The final gate (4 to 5 hours); its two real test mails are done ahead (H-155) | 🔵 everything passed except 1 of 3989 browser tests (3 Jan, 01:28): a small fault on the admin's Moderation page, talha.syed decides | A; Badshah | 3 Jan |
| 9 | IC-5, IC-7 | Signed-in look at staging and the countries (H-150, 45 min) | ⏳ can start now | Badshah | today |
| 10 | P5-12 J | Signed-in security scan and a key change on staging (H-78, H-104, 40 min); two scan reports read (H-157 ✅ 19:59: no high, one medium that was accepted before) | ⏳ H-78 first, on 3 Jan; H-104 waits for staging's old key, which talha.syed shares in the password manager | Badshah, B | today or 3 Jan |
| 11 | P5-12 K | Rebuild a server from the real backup (H-156) | ⏳ trial passed 14:54, the real run can start now | Badshah, B | today |
| 12 | P5-12 L, P5-13 E, P5-14 | Every requirement ticked off, demo video, release note | 🔵 what is left, by person: `docs/plans/p5-close.md`; preparation since 15:18 (proof lists, reviews, drafts, production release plan), until about 16:00; the close itself last | A, B | 3 Jan |
| | P5-14 | The same release on production (`v0.1.6`), before the phone checks of row 5, so that they test the final code | ⏳ talha.syed's yes is there; starts when the gate has passed | A | after that step passes, 3 Jan |
| | P5-14 | Temporary choices that still block: T-5 (old certificate files, with question 21) | ⏳ T-5 only; T-20 (H-157) and T-36 (Google's three links, H-28b) ✅ 2 Jan | Badshah, A, talha.syed | 3 Jan |
| | P5-14 c | The gate's staging part: 200 made-up visitors for 5 minutes | ⏳ prepared; talha.syed's yes is there, Badshah's yes in B's chat is missing (asked 15:31) | B, Badshah | 3 Jan, before 14:30 |
| 13 | **Phase 5 closed** | Your sign-off | ⬜ | talha.syed | 4 or 5 Jan (estimate) |

### 3. Extra work that came in between

| Belongs to | What happened | What we did |
|---|---|---|
| P5-14 c | A rehearsal of the final gate on 2 Jan showed that it would fail: 16 of 39 pages too big or too slow | fixed, live on staging since 14:19; the start page shows its text after 1.7 s instead of 3.3; the Scan page's limit is 211 KB on talha.syed's yes |
| P5-14 c | 8 old reference pictures, time limits too short, money rules without strong tests | fixed, live |
| P5-14 c | The gate's browser tests failed on things of their own: the tests used up the app's daily mail limit, Safari's Tab key on a Mac, pictures changed by other tests | corrected in the tests, green on `wip/fu-A-gate8`, still to land |
| P5-14 a | The release's tests found a button that can't be tapped on a phone (Appeal, on "My listings") | fixed: the page had lost its style file when the Market's code was split; every page checked for the same, a test guards it |
| P5-14 b | Four browser tests were unreliable; one hid a real Safari fault (a second tab missed an update) | all four fixed, live |
| P5-12 G | The server image used an old Node.js | fixed, live on production |
| P5-12 G | One deploy could read staging's and production's secrets together (404, H-149) | kept apart on both servers since 2 Jan, 11:37; the unused copies go after question 21 |
| P5-14 a | Lane A: 52 follow-ups of the "before launch" list; lane B: about 85 "after launch" lines | live on staging 2 Jan, 02:05 to 06:39 |
| P5-12 L, P5-14 | Proof lists, 2 Jan: most is proven; the review of the last release's code and security found only small points; older code since 21 Dec had no recorded code review | nearly all of it read by 15:30: one medium fault (the camera scanner says nothing when its code can't load), fixed in the next release before the launch; the rest is small |

### 4. After phase 5: the launch

| Code | Step | Waits for |
|---|---|---|
| S-01 | The client tests the app with our script (`progress/UAT.md`, walked by us) | phase 5 closed, the client |
| – | The client's answers (H-12, H-59, H-77, H-99, H-101, H-126) and prices abroad (T-29) | talha.syed, the client |
| – | The solicitor's approval of the legal pages (H-15, H-23, H-74, H-75) | talha.syed |
| P5-14 | Google Play: account, test build, at least 14 days of closed testing (H-12, H-125) | talha.syed, then Badshah |
| P6-01 | Fresh demo shops on production | the client's yes (H-99) |
| P5-13 D | The repository goes private | the launch, GitHub Pro (question 21) |
| S-02 | The set-up lock: a short yes by one of you whenever a release changes the server itself; the proposal is ready | **later** (talha.syed, 2 Jan); asked again before the first real customers |
| S-02 to S-05 | Last fixes, launch, two weeks of watching, handover (`progress/LAUNCH.md`); **the handover plan is written** (`docs/plans/handover.md`, draft, 2 Jan) | all of the above |

### 5. Done

| Code | What |
|---|---|
| ✅ P0 to P4, PD, DR, DI | Foundation, loyalty, shop portal, engagement, Market, game, design, both demos |
| ✅ P5-01 to P5-10 | Everything of phase 5 before production |
| ✅ Go-live 1 to 6 | Password reset, server work, fixes, walk on real phones, staging's server session, storage and keys |
| ✅ P5-12 A to E | Speed figures, log times, limit warnings, automatic checks, cost note |
| ✅ P5-12 G, 7.0 to 7.6 | Production runs (`v0.1.4`), backups on, two restores, rollback there and back, test alert, one mail through each provider |
| ✅ P5-13 A to C | Runbook, guides, practice release and rollback |
| ✅ IC-1 to IC-4 | Saudi Arabia, India and Pakistan live on staging |
| ✅ W7, W8, W9 | Google's reviewers' account (switched off), rating flow, "after launch" follow-ups |

## P0 — Foundation and design system
Details: [`docs/phases/P0.md`](phases/P0.md)

**P0-A · Repository, tooling, local infrastructure**

- [x] P0-01 · Skills check and repository scaffold
- [x] P0-02 · Local infrastructure and environment validation
- [x] P0-03 · Database foundation
- [x] P0-04 · Background jobs infrastructure
- [x] P0-A closed with `/subphase-complete` (post-push CI/staging completed by P0-14/P0-15 — retro rule)

**P0-B · Security baseline, auth, authorisation**

- [x] P0-05 · Security baseline
- [x] P0-06 · Authentication for all roles
- [x] P0-07 · Authorisation layer, action template, error model
- [x] P0-B closed with `/subphase-complete` (review fixes done; closed 10 Nov 2026: P0-14 CI green on main, run 42682167002)

> **Plan v4 order:** after P0-B comes **P0-E** (production foundation), then P0-C, then P0-D.

**P0-E · Production foundation (do before P0-C and P0-D)**

- [x] P0-17 · Test infrastructure and self-verification tooling
- [x] P0-14 · CI pipeline, gate scripts and production-parity testing
- [x] P0-19 · Auth hardening and library security conformance
- [x] P0-18 · Reliability primitives: outbox, Redis split, failure modes, safe migrations
- [x] P0-20 · Row-Level Security (mandatory)
- [x] P0-13 · Observability, SLOs and runbook
- [x] P0-21 · Compliance foundations (drafts)
- [x] P0-15 · VPS provisioning, staging stack, deploy without a registry, backups, restore drill, uptime (17 Nov; leftovers → P1-18, C-48, human)
- [x] P0-16 · Demo seeds
- [x] P0-E closed (officially, human 17 Nov; its light-close reviews run at the P1-A close, C-49)

**P0-C · Design system, motion, sound**

- [x] P0-08 · Tokens, fonts, global styles, motion preference
- [x] P0-09 · UI primitives and gallery
- [x] P0-10 · Motion primitives and page transitions
- [x] P0-11 · Sound and haptics
- [x] P0-C closed with `/subphase-complete`

**P0-D · Portal shells**

- [x] P0-12 · App shells, navigation and route groups
- [x] P0-D closed with `/subphase-complete` (13 Nov 2026; staging smoke + Sentry for the release pending until P0-15 — human's autopilot instruction)

- [x] P0 closed (officially, human 17 Nov; `gate:phase` for P0 + P1 runs in P1-18, C-49)
- [x] P0 closed by the human 17 Nov; remaining DoD evidence and the client demo (P0 + P1 together) at the P1 close (C-49)

## PD — Molten design (runs first; human, 20 Nov 2026)
Details: [`docs/phases/PD.md`](phases/PD.md) · Spec: [`design/reference/molten/`](../design/reference/molten/)

**PD-A · Foundation**

- [x] PD-00 · Reference, rules, docs (20 Nov)
- [x] PD-01 · Parity harness
- [x] PD-02 · Tokens, fonts, surfaces, living background, gilded edge
- [x] PD-03 · Motion core: FX engine, tiers, reduced motion, press kit
- [x] PD-A closed with `/subphase-complete` (22 Nov)

**PD-B · Controls**

- [x] PD-04 · Buttons, icon button, toast
- [x] PD-05 · Coin switch, liquid choice, segmented control, seal checkbox
- [x] PD-06 · Tabs, text field, star rating, slider, member card
- [x] PD-B closed with `/subphase-complete`

**PD-C · Structure and signature moments**

- [x] PD-07 · Floating dock and Scan button
- [x] PD-08 · Wallet stack, gold wipe into the shop, shop photos
- [x] PD-09 · Gilded Gate 2.0
- [x] PD-10 · Vault pour, reward unlocked, redeem code
- [x] PD-11 · Restyle built screens, full parity sweep, close (closed fast on the human's instruction 25 Nov; leftovers C-83 → P1-18, C-84/C-85 → P1-B close)
- [x] PD-C closed with `/subphase-complete` (needs H-49 human parity sign-off) — closed 25 Nov by the human's decision; H-49, reviews and QA moved to the P1-B close (C-85)

## P1 — Core loyalty
Details: [`docs/phases/P1.md`](phases/P1.md)

**P1-A · Shops and entry**

- [x] P1-01 · Shop entities, codes, hours, NFC records
- [x] P1-02 · Shop landing page `/s/[code]`
- [x] P1-03 · Gilded Gate entry animation
- [x] P1-04 · Join flow, profile completion, member ID
- [x] P1-A closed with `/subphase-complete` (staging step: H-48 done 22 Nov; staging smoke covered by the P1-B/P1-C closes; ticked 27 Nov at the P1 close)

**P1-B · Loyalty engine, Wallet, Vault**

- [x] P1-05 · Loyalty programme model and basic settings (18 Nov; C-58..C-61 carried)
- [x] P1-06 · Loyalty engine (pure services) (18 Nov; C-56 closed)
- [x] P1-07 · Wallet (19 Nov, 4703422; C-62..C-65 carried)
- [x] P1-08 · Ingot component, pour-on-view, Gold Vault page (19 Nov, db18c95; C-50, C-59, C-64 closed; C-66, C-67 carried)
- [x] P1-09 · Shop page (customer) (19 Nov; C-54 closed; C-68..C-74 carried)
- [x] P1-B closed with `/subphase-complete` (after PD-C, so its design review and QA see the Molten screens) — closed 25 Nov (H-49 approved; Sentry held until P2 start, C-88)

**P1-C · Requests, approvals, realtime**

- [x] P1-10 · Realtime (SSE) infrastructure (25 Nov)
- [x] P1-11 · Points requests (customer) (25 Nov)
- [x] P1-12 · Approve / reject, owner approval, reversals, receipts
- [x] P1-13 · Points expiry job
- [x] P1-19 · Motion specs assert the animation, not drawn frames (process, human 25 Nov; any time before the P1-C close)
- [x] P1-C closed with `/subphase-complete` — closed 26 Nov (C-92/93/94 human side-by-side carried to the P1-D close, H-54)

**P1-D · Celebrations, member QR, rewards**

- [x] P1-14 · Member QR and offline member card
- [x] P1-15 · Celebrations: points credited, reward unlocked, receipt
- [x] P1-16 · Rewards and redemption
- [x] P1-17 · Data-integrity reconciliation
- [x] P1-18 · Phase hardening (closed fast on the human's instruction 27 Nov; demo-relevant leftovers C-49 demo half, C-91, C-112 → P1 `/phase-complete`; the rest C-35/40/48/79/83/100/105/106/111 → P2-16)
- [x] P1-D closed with `/subphase-complete` — closed 27 Nov (C-92/93/94 human side-by-side moved to the P1 phase close, H-54; C-110 → P1-18)
- [x] P1 closed with `/phase-complete` — closed 27 Nov by the human's decision ("close it fast"): C-91 (human-accepted JS), C-112 done; `gate:phase` + DoD evidence at P2-16 (C-111); H-54 / H-55 with the human
- [x] P1 definition of done met and demo delivered (demo delivered: H-55 + H-54 done 28 Nov; DoD evidence at P2-16, C-111 closed 9 Dec; `docs/evidence/P2-16-Q.md` §3)

## P2 — Shop dashboard, onboarding and admin core
Details: [`docs/phases/P2.md`](phases/P2.md)

**P2-A · Shop operations**

- [x] P2-01 · Dashboard home
- [x] P2-02 · Requests page and member QR scanning
- [x] P2-03 · Customers, segments, customer profile, export
- [x] P2-04 · Staff management
- [x] P2-05 · Shop settings and upload pipeline v1
- [x] P2-06 · QR & NFC kit
- [x] P2-07 · Analytics page
- [x] P2-A closed with `/subphase-complete` — closed 2 Dec (code review M1 + M2 fixed; C-127 R2 lifecycle → P2-16 with H-08b, human)

**P2-B · Onboarding and billing**

- [x] P2-08 · Public registration page
- [x] P2-09 · Applications, activation, payments, invoices
- [x] P2-10 · Plan state machine and restricted mode
- [x] P2-11 · Email templates (2 Dec; C-89, C-121 closed)
- [x] P2-B closed with `/subphase-complete` (3 Dec 2026, lane A)

**P2-C · Admin core**

- [x] P2-12 · Admin shops: list, detail, suspend, close, view-as-shop (3 Dec, lane B; C-99, C-109, C-120, C-133, C-144 closed)
- [x] P2-13 · Admin customers: lookup, recovery, data requests, blocking
- [x] P2-14 · Admin QR & NFC batches
- [x] P2-15 · Admin team, audit log, overview, system page (5 Dec, lane B; C-97, C-123 closed)
- [x] P2-16 · Phase hardening (9 Dec, lane B; gate H-87, DoD walk Q, Demo 3 S, reviews T; C-35, C-40, C-48, C-79, C-83, C-105, C-106, C-111, C-130, C-302, C-303 closed; C-304 → P5-11, C-305 → P5-12)
- [x] P2-C closed with `/subphase-complete` (6 Dec 2026, lane B; Sentry clean, human)
- [x] P2 closed with `/phase-complete` (9 Dec 2026, lane B; Claude signed off, DECISIONS 9 Dec; `docs/evidence/P2-close.md`)
- [x] P2 definition of done met and demo delivered (DoD walk `docs/evidence/P2-close.md` §4; Demo 3 = P2-16 S, H-84; client hand-over H-14 and real phones H-13 stay the human's)

## P3 — Engagement
Details: [`docs/phases/P3.md`](phases/P3.md)

**P3-A · Reviews and feedback**

- [x] P3-01 · Rate your visit (customer)
- [x] P3-02 · AI review help
- [x] P3-02b · Review help: built-in draft writer, switched on (H-60, H-63, human 5 Dec 2026)
- [x] P3-03 · Feedback inbox, replies, low-rating alerts, Google summary
- [x] P3-A closed with `/subphase-complete`

**P3-B · Offers**

- [x] P3-04 · Offers model, creation, banner builder, Daily Drop rules
- [x] P3-05 · Offers feed, near me, featured, offer detail
- [x] P3-06 · Claims, saved offers, reminders, private offers, admin removal
- [x] P3-B closed with `/subphase-complete`

**P3-C · Notifications and announcements**

- [x] P3-07 · Notifications: inbox, Web Push, email, preferences
- [x] P3-08 · Announcements
- [x] P3-C closed with `/subphase-complete`

**P3-D · Engagement suite**

- [x] P3-09 · Happy hour gold
- [x] P3-10 · Suggestions inbox: birthdays and win-back
- [x] P3-11 · Refer a friend
- [x] P3-12 · Share cards, monthly recap, weekly owner email
- [x] P3-13 · Featured slots (admin)
- [x] P3-14 · Phase hardening
- [x] P3-D closed with `/subphase-complete`
- [x] P3 closed with `/phase-complete` (10 Dec 2026, lane A; Claude signed off, DECISIONS 9 Dec; `docs/evidence/P3-close.md`)
- [x] P3 definition of done met and demo delivered (DoD walk `docs/evidence/P3-close.md` §3; real-device push NOT VERIFIED → P5-11 (C-208, human 9 Dec); Demo 4 recorded in P3-14, real devices H-72, client hand-over H-14)

## P4 — Marketplace, game, moderation and fraud
Details: [`docs/phases/P4.md`](phases/P4.md)

**P4-A · Marketplace**

- [x] P4-01 · Listings: create, browse, detail, manage
- [x] P4-02 · Upload pipeline hardening and CDN origin
- [x] P4-03 · Reveal number, seller types, 18+ confirmation
- [x] P4-04 · Moderation: keywords, pre-moderation, reports, actions, appeals, strikes
- [x] P4-05 · Marketplace legal drafts and OSA risk-assessment template
- [x] P4-A closed with `/subphase-complete`

**P4-B · Mini game**

- [x] P4-06 · Stack the Gold game
- [x] P4-07 · Leaderboards, game rewards, anti-cheat
- [x] P4-B closed with `/subphase-complete` (11 Dec, lane B: merge `ff238dd2`; signed-in staging screens NOT VERIFIED → H-13)

**P4-C · Trust and platform settings**

- [x] P4-08 · Fraud monitor
- [x] P4-09 · Content settings and broadcasts
- [x] P4-10 · Phase hardening (14 Dec, lane A; cut short by the human 14 Dec: staging steps H–J, the rest of G and the demo photos carried C-221–C-226, C-100/C-127/C-217 → P5-12; merge on main, CI 49194819936 green on `8f8edafb`)
- [x] P4-C closed with `/subphase-complete`
- [x] P4 closed with `/phase-complete` (14 Dec, lane A; fast close by the human: no heavy gate, no evidence file, no video; main CI 49200333760 green on `18a9eff2`, Deploy 49204743778 on `337e9625`, staging quick check 200s)
- [x] P4 definition of done met and demo delivered (14 Dec, human's fast close; the Market/game demo → P5-14 (C-224); open: H-74 solicitor, H-75/H-77 client incl. the OSA risk assessment; production Market stays off until `draft: false`)

## DR — Demo release (17–21 Dec 2026; human 17 Dec: runs before everything else)
Details: [`docs/phases/DR.md`](phases/DR.md). Bare minimum for the client's demo on staging (shop owners); heavier work waits for P6. Serial mode.

- [x] DR-01 · Wind down parallel mode, park production work (17 Dec, lane B)
- [x] DR-02 · Staging as the demo environment (18 Dec)
- [x] DR-03 · Core journey walk on staging (18 Dec)
- [x] DR-04 · Fix demo blockers (20 Dec)
- [x] DR-05 · Demo pack and handover (20 Dec)
- [x] DR closed: demo handed to the client (human's word, 21 Dec)

## DI — International demo (Saudi Arabia, India, Pakistan; human 21 Dec 2026: runs before P6 continues)
Details: [`docs/phases/DI.md`](phases/DI.md). Demo only, on staging, English only, behind `DEMO_MODE`; aim 23 Dec 2026. Serial mode.

- [x] DI-01 · Shop country and sign-up outside the UK (22 Dec)
- [x] DI-02 · Mobile numbers from the four countries (22 Dec)
- [x] DI-03 · Local time, money and wording (22 Dec)
- [x] DI-04 · Demo notice and demo terms (22 Dec)
- [x] DI-06 · Install pages: one for customers, one for shops (22 Dec)
- [x] DI-07 · Scanner: ask for the camera again after a "Block" (22 Dec)
- [x] DI-05 · Staging check and hand-over (22 Dec)
- [x] DI closed: the client has the international demo (human's word, 22 Dec)

## P5 — Completeness, hardening, PWA, Play Store, release candidate
Details: [`docs/phases/P5.md`](phases/P5.md)

**P5-A · Customer completeness and installable app**

- [x] P5-01 · Me, privacy and data, help
- [x] P5-02 · PWA: manifest, service worker, offline, updates (16 Dec, lane B)
- [x] P5-03 · Install flows (16 Dec, lane B)
- [x] P5-04 · Android app (Trusted Web Activity) and Play listing
- [x] P5-A closed with `/subphase-complete` (17 Dec, lane B)

**P5-B · Legal and compliance completion**

- [x] P5-05 · Legal pages and cookie notice (14 Dec, lane B; C-51, C-132, C-308, C-309, C-310, C-311 closed; C-313 → P5-14)
- [x] P5-06 · Compliance audit
- [x] P5-B closed with `/subphase-complete` (15 Dec, lane B: code `8886be6d`; signed-in staging smoke NOT VERIFIED)

**P5-C · Quality gates**

- [x] P5-07 · Security checklist completion (16 Dec, lane A; landed with carries, human 16 Dec: C-16, C-118, C-300 closed; C-211 + C-228 + C-229 → P5-12, C-230 → P5-13, C-227 + C-231 → P5-14; merge `28c72be7`, CI 49719478748 green on `2160b006`)
- [x] P5-08 · Performance pass (16 Dec, lane A; C-225 closed; robots/sitemap, Lighthouse on 37 routes, bundle report, images, EXPLAIN top 20, caching headers; passkey client on demand after the P5-07 rebase; ceilings accepted by the human; merge `73fc8ed7`, CI 49761837074 green on `1d0d56e8`)
- [x] P5-09 · Accessibility pass
- _P5-10 and the P5-C close moved to P6 (human, 17 Dec 2026)._

## P6 — Production and launch (after the demo; human 17 Dec 2026)
The open P5 work, moved here unchanged: IDs, briefs (`docs/phases/P5.md`) and CARRIED rows keep their P5 names. Starts after the DR close.

- [x] P5-10 · Visual regression baselines
- [x] P5-C closed with `/subphase-complete` (21 Dec, autopilot)
- [ ] P6-01 · (lane B) Demo shops: move their staging data to production or start them fresh (decided with the client; resolves T-23). **Decided 23 Dec (human Badshah): start the UK demo shops fresh, nothing is moved** (replaces the client's answer of 21 Dec, H-134; the client is told by H-99). Non-UK demo shops (DI) are never moved: deleted after the demo on the human's word (resolves T-32)

**P5-D · Production readiness**

- [ ] P5-12 · Production infrastructure, backups, monitoring (lane A; steps in `docs/plans/p5-12.md`)
  - [x] A · Speed and error numbers per page on the System page (16 Dec)
  - [x] B · How long logs and invoices are kept (16 Dec)
  - [x] C · Warnings at 70% of every free limit (16 Dec; fired for real with step I)
  - [x] D · Automatic check of the live site every 10 minutes (17 Dec)
  - [x] E · Cost note and server instructions (16 Dec)
  - [ ] F · Staging and production behind a Tunnel · staging **done** 1 Jan (go-live point 5) · left: production, with point 7
  - [ ] G · Production up · go-live point 7
  - [ ] H · Backups to R2 · staging (17 Dec) and production (1 Jan) back up there, both restores of production's first backup passed (H-147) · left: production's own health page looked at; Backblaze closed on 21 Jan
  - [ ] I · Cloudflare rules, email authentication, every alert fired once · with point 7
  - [ ] J · Staging checks carried over from P4 and P5-07 · receipt files and the clean-up rules are **done** · left: listing photos (C-217), the ZAP counts (C-211), signed-in ZAP and key rotation (H-78, H-104)
  - [ ] K · Rebuild a server and restore: tool ready, passed on generated data (23 Dec) · left: the run with the real backup
  - [ ] L · Criteria walk, gate, close
- [ ] P5-11 · Cross-device verification (lane A); the load test is **skipped** (talha.syed, 30 Dec)
  - [x] Load test tools built and tried on a laptop (23 Dec)
  - [x] TalkBack check on Android (H-127, 25 Dec)
  - The load test on production · **skipped**, not done (talha.syed, 30 Dec; DECISIONS)
  - [ ] Phone checks, iPhone included, notifications and VoiceOver (H-67) · waits for go-live point 7
- [ ] P5-13 · Runbook, operator docs, release workflow (lane B)
  - [x] A · Every procedure names its alert and its owner (23 Dec)
  - [x] B · Runbook, admin guide and shop guide finished and reviewed (23 Dec)
  - [x] C · Practice release and rollback · production 1 Jan, staging 2 Jan, there and back; production refuses a version without green CI (`docs/evidence/P5-13-walk.md`)
  - [ ] D · Repo back to private · **decided** 29 Dec (talha.syed): the same repo goes private at launch, when everything else is done
  - [ ] E · Criteria walk, gate, close
- [ ] P5-14 · Release candidate (lane A)
  - [x] Camera scan test back on iPhone and WebKit (23 Dec)
  - [x] The database itself checks the version of the shop terms (23 Dec)
  - [ ] No temporary choice left open (`progress/TEMPORARY.md`)
  - [ ] Google Play: test build and closed test (H-12, H-125) · to do, talha.syed starts it on 2 or 3 Jan; needs production up
  - [ ] The one heavy test run of everything, demo video, release note
- [ ] P5-D closed with `/subphase-complete`
- [ ] P5 closed with `/phase-complete`
- [ ] P5 definition of done met and demo delivered

## IC — More countries (human talha.syed, 27 Dec 2026: approved, bare minimum)
Details: [`docs/plans/countries.md`](plans/countries.md). Saudi Arabia, India and Pakistan, no other country; English only. IC-6 was dropped (talha.syed, 27 Dec). Lane A (talha.syed, 29 Dec; was lane B), work pool W4 and W5 of `docs/plans/go-live.md`.

- [x] IC-1 · A switch per country on production, apart from the demo · live on staging 29 Dec, release 1
- [x] IC-2 · Each country sees its own shops, offers and Featured places · live on staging 29 Dec, release 1
- [x] IC-3 · Happy hours on the shop's clock · live on staging 29 Dec, release 1
- [x] IC-4 · Law and privacy: country sections, recorded agreement, 18+ outside the UK, Market UK only, "Featured · Ad" · live on staging 31 Dec, release 2; logs kept 180 days on the server too
  - [x] Legal texts per country, terms and 18+ at joining · live on staging 31 Dec
  - [x] Market UK only · live on staging 31 Dec
  - [x] "Featured · Ad" · live on staging 31 Dec
  - [x] Logs kept 180 days, incident steps, privacy records · on the server and live 31 Dec
- [ ] IC-5 · Billing in the shop's currency · live on staging 31 Dec, release 2; a signed-in look at the admin and owner screens there is left
  - [ ] Payments, invoices, mails and tax number in the shop's currency · live on staging 31 Dec, signed-in look left
  - [ ] Admin forms and lists in the shop's currency · live on staging 31 Dec, signed-in look left
  - [ ] The field for a shop's tax number (admin and owner) · live on staging 31 Dec; seen on the Mac at phone and desktop size, signed-in look on staging left
  - [ ] Prices per country on `/join` and `/admin/plans`, provisional ones · live on staging 31 Dec; `/join` seen there, `/admin/plans` left
- [ ] IC-7 · One full journey per country, release, phone check · the journeys pass on CI in every browser and the release is live (31 Dec); the check on a real phone is left

## S — Stabilisation and launch
Details: [`docs/phases/S.md`](phases/S.md)

- [ ] S-01 · Client acceptance testing (UAT)
- [ ] S-02 · Bug fixing and polish
- [ ] S-03 · Launch
- [ ] S-04 · Post-launch monitoring (first two weeks)
- [ ] S-05 · Handover
- [ ] Launch complete and handover done
