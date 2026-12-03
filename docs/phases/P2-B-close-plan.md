# P2-B close: fix batch (3 Dec 2026, lane A, `wip/P2-B-close`)

Reviews of the unreviewed P2-B commits (`d985b00..89ded00`): code APPROVE WITH FIXES (1 HIGH), security PASS WITH
FIXES, design PASS WITH FIXES. CLAUDE.md §4 findings policy: HIGH test-first before the close; MEDIUMs in one batch
before the close; LOWs → `progress/FOLLOWUPS.md` (done, lines tagged "P2-B close review"). Tick each line with its
commit. Duplicates are merged (security M1 = code L6).

## Done
- [x] C-136 support re-send mails the real plan: definer `owner_invite_plan` (0057), job reads it for every sender (`61ed3ee`)

## HIGH (test first)
- [x] **CR-H1** renewal idempotency: client `requestId` (uuid per dialog open) in RENEWAL_INPUT, `payments.idempotency_key` UNIQUE; 23505 → the existing renewal's result. Integration: same key twice → one payment, one invoice, one extension (`src/lib/billing.ts:160`, `services/billing.ts:212`, `PlansBoard.tsx:298-328`)

## MEDIUM batch
- [x] **SR-M1 / CR-L6** `/join` per-IP pre-filter before validation and Turnstile (`rateLimit` on the action, fail closed); test: over the limit with a bad token → 429, no siteverify call
- [x] **SR-M2** email subjects: `application-received` / `application-rejected` static subjects; refuse URL-like text in the `/join` name fields; DECISIONS exception for owner/admin-set shop names in other subjects; test that those two subjects carry no props
- [x] **CR-M1** admin client actions catch offline/5xx and show `networkErrorMessage()` (PlansBoard in `9b3b0f4`; ApplicationReview ×3, InvoiceSettingsCard, ApplicationNotes, ResendOwnerInvite + `network-errors.test.tsx`, red→green)
- [x] **CR-M2** postcode + pin checks before the per-email limiter; test: 3 postcode refusals then a valid submit → received
- [x] **CR-M3** `insertFirstProgramme` → `repos/loyalty.ts`; owner-invite insert/read-open/reissue → new staff-family `repos/owner-invites.ts` (staff.ts is 663 lines and lane B edits its import line), all in the caller's `tx`
- [x] **CR-M4** split files over ~300 lines: repos/billing.ts → billing + application-reviews + invoices (+ owner-invites), services/applications.ts → + application-activation, ApplicationReview.tsx → + ActivationFields/Checklist/Dialogs, PlansBoard.tsx → + RenewalDialog/InvoicesList/rows, JoinForm.tsx (308) → + JoinFields/JoinResult (`2241c20`, `3244b7e`, `8957bc1`, `8be7c96`, this commit)
- [x] **CR-M5** `deploy.yml` dispatched-deploy CI lookup by `head_sha` (paginate), newest-100 only as the fresh-run fallback; KI-138 note; verified against the API (15 Nov green SHA: head_sha 1, newest-100 0)
- [x] **DR-M1** locked controls look disabled under `fieldset[data-plan-locked]` (IconButton, Chip, Checkbox), not under the hydration lock; unit test — `plan-lock-look.test.tsx` (jsdom cascades molten.css; red without the rule)
- [x] **DR-M2** admin forms don't dim during the hydration lock (`fieldset[data-hydrating]` keeps full opacity, `progress` cursor) (molten.css: lock) — `:not([data-hydrating], [data-hydrating] *)` on `.m-btn`/`.m-field` disabled dimming, cursor `progress`; same test
- [x] **DR-M3** plan cards: focus token on the label, radio dot from `scale-95` + opacity with `--dur-tap`, placed surfaces (or DECISIONS) — `.m-placed.m-choice` (chosen: ivory + gold ring; focus: `--focus` outline) in molten.css, dot `scale-95`+fade on `--dur-tap`; `plan-cards.test.tsx`
- [x] **DR-M4** `/join` answer panel without the form's heading and intro — heading + intro moved into `JoinForm`, so `JoinResult` replaces them; registration.spec asserts both gone
- [x] **DR-M5** Settings plan card copy: "ends on", restricted = read-only dashboard (approvals/redeem still work, gold kept), how to renew — "ends on", restricted read-only copy, renew line for expiring/grace/restricted; DECISIONS "renewal copy"; plan-lock unit + plan-states.spec updated
- [x] **DR-M6** PlanLock "View plan" link `hit-44`

## Also before the close
- [x] dashboard flake `[P2-01] Overview with 6 open requests…` (dashboard.spec.ts:186; FOLLOWUPS): fixed `b6b9e32` (KI-49 monitoring wait before offline); spec-repeat desktop1440 ×20: 20/20 (run 47105088779)
- [x] full 5-project E2E (CI on the branch push) green: CI 47105080562 on `b6b9e32`; CI 47109982370 on `bfe367b` (perf job re-run after the KI-48 A/B: main 9/10, branch 10/10)
- [x] QA on changed screens (/join, admin applications + plans, owner banners, Settings plan card, lock) after the batch: qa-engineer, Chromium + WebKit, prod build: 0 major, 6 minor; fixed /join Submit dim before hydration (data-hydrating) + answer email mid-word break (wrap-anywhere), PlanCards reduced-motion comment; 4 minors → FOLLOWUPS
- [x] staging smoke inside `pnpm parallel staging freeze`, Sentry: smoke PASS on `056d5df` (3 Dec 21:40 IST); Sentry clean for `056d5df` (human)
- [x] progress commit on main (SESSION_LOG "code-review done", PHASES tick, lane block), Docker tidy
