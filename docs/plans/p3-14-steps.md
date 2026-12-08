# P3-14 step plan (lane A, autopilot 7 Dec 2026)

_The orchestrator's split of `docs/phases/P3.md` P3-14 into steps, with the run log and the B2 security design check. Read with the lane A block in PROGRESS. Delete when P3-14 lands._

Not on the CLAUDE.md §4 security list; steps C1/C2 change unsubscribe/limits/auth-adjacent code → flagged for the P3 close security-reviewer.
Criteria [AFTER P2-16]: 1 gate:phase, 3 k6, 4 fan-out 10k, 6 axe (in gate:phase), 8 rollback, 11 Demo 4 dry run, D13 en-GB locale (playwright.config.ts lock).
Do NOT touch (lane B P2-16 / locks): tests/load/, scripts/load-*, scripts/gate-staging-run.sh, scripts/lib/staging-*, playwright.config.ts, package.json.
Next free lane A IDs (7 Dec 21:45): C-210, KI-225, H-71, T-21. Next migration number on main: 0116.
Steps (branch wip/P3-14 from origin/main unless said):
A. PD-10 vault parity flake (FOLLOWUPS [P3-14] PD-10 line; vault-first-view-390 3.6% vs 2.2%; suspect shared clock per context, KI line ~257). Debug on wip/dbg-* with spec-repeat.yml. LOCK first if any -snapshots/ or tests/e2e/fixtures/ file changes.
B. Demo + gate seed (src/server/db/demo-seed.ts): offers of every kind with banners incl. age-restricted (FOLLOWUPS L148), feedback across ratings, suggestions, happy hours, referrals, opted-in/out/muted members, QA Q7 joined_at. Gate: seed idempotency integration test.
C1. Weekly email / unsubscribe server LOWs: L222 weekly_email_enabled_at (migration), L229 L1/L2, L233 F-4, L228 L1/L3/L4; L228 L2 is src/proxy.ts → LOCK + full 5-project E2E (every page).
C2. Other server LOWs: L229 L3/L4/L6, L228 L5–L9, L152 offer_banner_variants shared fn (migration), L233 F-2 ownerScopeForJob, L206 push TLS session cache, QA Q9 SSE per-user cap (P1-10 code → security-reviewer). L199 filterDraft = re-decision only.
D1. Owner/dashboard UI (L230/L231: Q3 SignInAgain + ShareCardButton 401, Q4 referral settings stale check, Q10/Q11 Add a window, hint "1–1,000", InviteCard empty:mt-0). Shots 320/1440.
D2. Customer UI (L150 GPS 3 dp, Sign in wrap 320, .m-panels shadow [LOCK if molten.css/globals.css, every page], offers right column 1440; L208 inbox; L212 friend bonus; L232 compact happy-hour badge; L230 recap labels, IngotArt hex drift test, Me empty; Q5 long name; Q6 unsubscribe "already stopped"; Q8 badge on More from). Shots 320/390/1440.
E. Test support: L211 trackRsc → tests/e2e/support/rsc.ts (5 specs) — support change = full 5-project E2E (CI push run); L210 D14 shots (minus iOS needs-install, H-67).
F. RUNBOOK P3 sections (criterion 9): push provider failure, AI spend caps (extend §23), announcement stuck in fan-out, email failover, email budget near cap. New headings after lane B's §32.
G. Gate prep: P3 rules modules into stryker.config.mjs, test:mutation on them, kill survivors ≥ 80% (not while H-87 runs here); Lighthouse routes offer detail + rate sheet (tests/perf/lighthouse.spec.ts); ZAP weekly baseline review (criterion 10); criterion 2 verify.
H. Re-decisions in DECISIONS: L207, L223 (human), L199, L228 L4.
Tick blockers: C-208 (H-67 human real-device push); stale C-301 row in PROGRESS CARRIED (fixed 9d836e35, migration 0103, CI 47637398049) → remove on main.

## Run log
- A done 5624076f (KI-225 parity holdNew); CI 47865097366 parity Chromium passed.
- B partly done 5b816c51 (engagement seed; DECISIONS 7 Dec "P3-14 step B"). PARKED: offers seed — moz_worker lost INSERT on offers (0103, C-301). Options (a) ownerScopeForDemoSeed allowed by ESLint only in demo-engagement.ts (eslint.config lock + security review), Brew & Bloom only via createOffer; (b) seeded owners with TOTP for other shops (FOLLOWUPS L78); (c) SECURITY DEFINER seed fn. Suggested: (a). Draft: origin/wip/dbg-P3-14-offers-draft (docs/plans/drafts/p3-14-offers-seed.md).
- HUMAN 7 Dec ~22:20 IST: offers seed → option (a). Step B2 after C1: security-reviewer design check first; pnpm parallel lock eslint.config.*; ownerScopeForDemoSeed(systemScope) allowed by ESLint only in demo-engagement.ts; Brew & Bloom offers via createOffer after the main transaction (yesterday's Drop so Demo 4 creates today's); test first; security-reviewer on the diff; DECISIONS "P3-14 step B2 (human chose a)"; unlock after.
- C1 done 0ab61089 (migration 0116 weekly_email_enabled_at; proxy lock held by lane A, 17c004f); CI 47873311541 running. Left to H: L228 L3, L228 L4, L229 L2/L233 F-4 (DECISIONS 7 Dec "P3-14 step C1"). Security-reviewer at P3 close must cover C1 (unsubscribe token issuedAtSec, proxy decoded path).
- B2 security design check (7 Dec 22:45): APPROVE WITH CHANGES. Draft on wip/dbg-P3-14-offers-draft is NOT usable (inserts offers directly as moz_worker; 7/9 offers for shops without owners) → rewrite. Required:
  1. ownerScopeForDemoSeed() NO args → mintShopScope({userId: DEMO_OWNER_ID, shopId: BREW_ID, role:"owner"}); constants in one small shared module (authz must not import db/demo-seed).
  2. Runtime guard: throw unless env().APP_ENV ∈ {local,test,staging} AND dbProcess() ∈ {worker,test}. No SystemScope param (seed.ts uses raw dbAs("system"); eslint forbids systemScope/mint* in src/server/db/**).
  3. ESLint (eslint.config.mjs, LOCK): ownerScopeForDemoSeed in OPT_IN_RULES, allowed only in src/server/db/demo-engagement.ts; cases in scripts/eslint-scope-rules.test.ts (other file, relative path, dynamic import).
  4. Only Brew & Bloom offers (orchestrator decision: drop other shops' offers; DECISIONS).
  5. notify:false on every seeded createOffer; no notice/outbox from banners/announcements.
  6. Private offer via sendPrivateOffer to the demo customer's membership only (or document that one in-app notice as accepted).
  7. Idempotent: skip existing (shop, kind, title) under owner scope; each offer in its own withScope tx after main seed tx. Beware OFFER_PUBLISHES_PER_DAY (20/day Redis key survives --reset) — seed must not eat Demo 4's publish budget (count seeded publishes; keep few).
  8. Yesterday's Drop: createOffer with now = previous UK day for that one Drop only.
  9. Fixed seed IP; one system-actor audit row per run (demo.seed_as_owner, meta {shopId, offers:n}) in the same tx (SECURITY §3/§12).
  10. Tests: helper throws in web process and APP_ENV=production; after seed zero offer_new/private-offer outbox rows except allowed one; 2nd run inserts 0 offers; RLS refuses another shop under this scope.
  12. Final diff → security-reviewer.
  Files: src/server/authz/scope.ts, eslint.config.mjs, src/server/db/seed.ts, demo-engagement.ts, services/offers.ts, offer-notices.ts, private-offers.ts, scripts/eslint-scope-rules.test.ts
- C2 part 1 done 015aae9b (pushed 22:55; migration 0117 offer_banner_variants rules; DECISIONS 7 Dec "P3-14 step C2 part 1"). Still open from C2: L228 L8 (percent typing ripple, reverted) and QA Q9 (SSE per-user cap: cause unclear, options in DECISIONS, needs security-reviewer design check first).
- Needs security-reviewer (diff 015aae9b, and C1 0ab61089 unsubscribe token/proxy): drizzle/0117_*, src/server/authz/scope.ts, src/server/db/process.ts, services/share-card-route.ts, share-cards/render-gate.ts, integrations/push/index.ts, repos/marketing.ts, repos/recaps.ts, src/lib/notification-consent.ts. P3-14 isn't on the §4 list, but these touch authz/limits/consent → review them before landing, not only at the P3 close.
- CI 47873311541 (0ab61089): WebKit shard 2/5 failed in `playwright install --with-deps` (no test ran; KI-204 class); superseded by the push of 015aae9b at 22:55.
- Note: spec-repeat.yml can't run parity specs (no parity-* project, no PARITY=1); adding them needs the .github/workflows/ lock.

- 8 Dec (lane A, Mac): KI-226 fixed on `wip/KI-226` `d3ef0ece`; `wip/P3-14` rebased onto it (`9f160eb9`, force-push by the human's OK). security-reviewer on `d3ef0ece..9f160eb9`: APPROVE, 5 LOWs (FOLLOWUPS; L4 and L3 fixed in B2).
- B2 built 8 Dec (DECISIONS 8 Dec "P3-14 step B2"): items 1–10 done (`ownerScopeForDemoSeed`, `demo-ids.ts`, ESLint lock + tests, Brew & Bloom only, notify:false, private offer to the customer, idempotent, yesterday's Drop, `demo.seed_as_owner` audit row, tests). Item 12 (security-reviewer on the B2 diff) running.
- F done 8 Dec: RUNBOOK §33 push provider failure, §34 announcement stuck in fan-out, §35 email failover + budget near the cap, §36 review help kill switch and spend (no paid AI since P3-02b); VAPID rotation is §24 (criterion 9).

## Remaining order
1. CI on 015aae9b → fix red first. 2. security-reviewer on 0ab61089..015aae9b (fix HIGH first). 3. B2 offers seed (requirements above). 4. C2 rest (L228 L8; Q9 after a design check). 5. D1, D2, E, F, G, H. 6. Land once staging is open (merge-steward land; rebase + `pnpm parallel:migrations` if main gained migrations). 7. [AFTER P2-16] criteria 1, 3, 4, 6, 8, 11, D13. Tick blockers: C-208 (H-67), stale C-301 row in PROGRESS CARRIED (fixed 9d836e35) → remove.
- C2 rest 8 Dec: L228 L8 fixed (`asHappyHourPercent`, unit test); QA Q9 explained, no change (DECISIONS 8 Dec "P3-14 step C2: QA Q9"). C2 done. P3-14 rebased onto `wip/KI-226` `b9f0de57` (← main `a1129ddc`), FOLLOWUPS-only conflicts.
- D1 done 8 Dec: Q3 Sign in links (HappyHourEditor, ReferralSettings, InviteCard, settings cards via `SettingsCard signedOut`, ShareCardButton 401), Q4 referral stale check (`baseBonusGold`, DECISIONS 8 Dec "P3-14 step D1"), Q10 `celebrate={false}`, Q11 `suggestNewWindow`, hint 1–1,000, InviteCard `empty:-mt-4`. Tests: unit 4 new files/blocks, referral int+authz 53/53. Shots 320/1440 still to take (with D2's shots).
- 8 Dec: D2 part done (Q6, Q8, Q5 + tile labels, L150 GPS, IngotArt drift test, Me placeholder). security-reviewer on `9989d652..65743997`: APPROVE, 2 LOWs → FOLLOWUPS.
- 8 Dec (14:10–15:10 IST): **D2 rest done** `815bad19`: visitor Sign in (46 px, nowrap; E2E at 320), `.m-panels` `overflow-x: clip` (molten.css lock, lane A), shop offers head the right column from lg + `.m-feed-column` keeps the strip in it (E2E placement + strip edge), `inboxShopLine` + `text-h3` row titles, `Celebration.friendBonus` (+ live region; int referral-bonus 37/37 with celebrations), compact wallet happy-hour badge (unit + E2E). **E done** `b1378995`: `tests/e2e/support/rsc.ts` (5 specs import it). Local prod E2E of the changed specs (chromium, pixel7, desktop1440): 97 passed; push flow red only for KI-218 (green with a throwaway VAPID pair, `--rebuild`); "toast shown before a navigation" failed once under 5 workers, 2/2 alone (watch CI). CI 48027303889 on `b1378995` running. design-reviewer on D1+D2 shots running. Left: L210 D14 shots (P3-07 explainer at 320, WebKit), G, H, [AFTER P2-16] items.
