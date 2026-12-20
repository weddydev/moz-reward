# Phase DR — Demo release (17–21 Dec 2026)

_Human, 17 Dec 2026: the client hands a **demo version** to a few shop owners on 21 Dec (told it is a demo). It runs on **staging**. Bare minimum only: what makes scan → join → earn → redeem and every page work without errors. Everything heavier waits for **P6** (the open P5 work, IDs kept). Normal (serial) mode, one task at a time; parallel mode is off (DECISIONS 17 Dec). **talha.syed's laptop does all of DR** (budget: about 7 sessions in total; Badshah's account is nearly out, so lane B only finishes its in-flight items). Plan: session 1 DR-01 + DR-02 · session 2 DR-02 deploy + checks · session 3 DR-03 support + DR-04 · session 4 DR-05 · the rest is buffer._

_**20 Dec 2026 (human talha.syed): handed to Badshah's laptop** (old laptop back): the demo's human tasks first, then his Claude finishes DR (DECISIONS 20 Dec; PROGRESS handoff note)._

## How to work this phase
- Scope test for every item: **does a shop owner or their customer hit it in the demo?** No → FOLLOWUPS or P6, not DR.
- Each code fix: test first, `pnpm gate:task`, green CI, deploy to staging. No `gate:phase`, no QA agent sweep, no k6, no parity/visual runs, no autopilot (token budget, human 17 Dec).
- Security-relevant files still get `security-reviewer` on the diff (CLAUDE.md list); COMPLIANCE §1 (no review gating) unchanged.
- **Staging is opened to the public: its basic-auth login is removed** (human, 17 Dec 2026). `noindex` headers, Cloudflare proxy, Turnstile, rate limits and sign-in stay; admin pages go back to passkeys (T-21 ends).

### DR-01 · Wind down parallel mode, park production work
**Build:** lane B lands `wip/fu-B-contrast` (C-319 + KI-370/KI-322 fixes) if its CI is green and ticks the P5-A close; then `/checkpoint`, `pnpm parallel mode off` (parallel.md §G), Baton `free`, and a Signal row "lane B stopped". Lane A's `wip/P5-12` (`0040c864`, C-232 lock canary, not landed) is **parked** for P6.
**Acceptance criteria:** PARALLEL.md `Mode: off`; PROGRESS has one Handoff note naming every parked branch (branch + HEAD + what's left); main CI green.
**Edge cases:** `fu-B-contrast` CI red → park it as well (it is not a demo blocker), note in the handoff. **Lane B's stop Signal not on main** → lane A waits for it (human 17 Dec: don't start before lane B replies); only on the human's word does lane A do §G step 2 itself: `pnpm parallel mode off`, lane B's branches named as parked with their pushed HEADs, P5-A close left for P6 if not ticked.
**Verify:** `pnpm parallel status`, `pnpm clear:check`.

### DR-02 · Staging as the demo environment
**Build:** (1) stop the weekly demo-data reset on the staging host (timer disabled; RUNBOOK line) so shop data survives; never run `db:seed --reset` on staging again until P6. (2) Every feature the demo shows switched on (Marketplace flag on; check the others in the admin flags card or with a read-only query; never `pnpm demo:credentials` for staging in a Claude session (DR-02 security design check M3)). (3) **Remove staging's basic-auth login** (`infra/caddy/Caddyfile.staging`; deploy.yml / scheduled.yml / gate-staging-run / moz-deploy checks that send or expect it adjusted so nothing asserts a 401) and keep `X-Robots-Tag: noindex`. (4) **Admin passkeys back on staging:** remove the `demoPasskeyExempt` exemption (T-21 resolved; the reset is off, so a registered passkey now survives), the developers register passkeys. (5) Demo shops set on a plan state that can't lapse into read-only or send invoices during the demo (P2-10 state machine; until 31 Mar 2027 unless the human says otherwise). Security-relevant: `security-reviewer` on the diff.
**Acceptance criteria:** host `systemctl list-timers` shows no demo-reset timer; staging Deploy green; `/api/health/live` 200; feature flags listed on; anonymous `curl -sI https://staging.mozrewards.com/` answers 200 with `X-Robots-Tag: noindex`; `/admin` asks for a passkey; T-11 and T-21 moved to Resolved; T-23 written (TEMPORARY); Marketplace on (human 17 Dec): every Market screen shows the demo draft-rules notice while the three pages are drafts (T-24, E2E `[DR-02]` in `marketplace-legal.spec.ts`).
**Edge cases:** a Deploy re-enables the timer (check the deploy script; disable at the source); the reset already ran this week (demo shops created after it).
**Verify:** host command output, curl with the staging login.

### DR-03 · Core journey walk on staging
**Build:** the existing staging smoke, plus a **human phone walk** (H-114, ~20 min): print or show a shop QR → scan with a phone camera → shop page → join → member card → request points → staff approves on the dashboard → reward ready → redeem; install the web app and open it once. Claude then reads Sentry for the walk window.
**Acceptance criteria:** every step of the walk done on one Android and (if available) one iPhone; no error page, no console error the walker sees; Sentry shows no new issue from the walk.
**Edge cases:** the camera's in-app browser and the installed web app (no login prompt any more; join must still work there).
**Verify:** H-114 notes, Sentry list.

### DR-04 · Fix demo blockers
**Build:** fix only what breaks scan, join, sign-in, earn, approve, redeem, or shows an error page in DR-03. Everything else → FOLLOWUPS `[P6]`.
**Acceptance criteria:** each blocker has a failing-then-passing test, green CI, a staging Deploy, and the walk step re-done by the human.
**Verify:** CI run ids, Deploy id.

### DR-05 · Demo pack and handover
**Build:** onboarding uses the real flow (human 17 Dec): the client sends the `/join` register link to each demo shop owner, the owner applies, a developer approves the application in admin (passkey), the owner signs in; each shop then prints its QR from the QR & NFC kit. Check once with a test application that activation gives a plan that can't lapse during the demo (DR-02 item 5) and that the owner's emails (application received, approved, sign-in) arrive; `docs/DEMO_SHOP_GUIDE.md`, one page for shop owners (staging address, how customers join, how staff approve points and confirm rewards, "this is a demo: data may be reset before launch", what is not in it yet: no Play Store app, legal texts awaiting the solicitor); the handover message to the client.
**Acceptance criteria:** a test application goes apply → approve → owner signs in → QR printable on staging, emails received; the guide read end to end; the client has the address and guide by 21 Dec.
**Verify:** the test shop in the admin list, guide file, the human's confirmation it was sent.

- [x] DR closed: demo handed to the client (human's word, 21 Dec 2026); P6 starts.
