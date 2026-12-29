# W3: production closed to strangers (go-live point 8, option B)

Build brief from the security design check of 29 Dec 2026 (on `a5a2f46d3`, read only; verdict GO). Goes with `production-first-deploy.md` §5; where they differ, this file wins. Kept small on talha.syed's word (D1): one setting, one list, one helper module, about 8 call sites, no migration, no proxy change.

## 1. Accounts and sign-in mails
- Customer accounts come from two flows only, the email-link verify and the Google callback; both pass `user.create.before` in `src/server/auth/auth.ts`. Staff and admin invites (`createInviteAccount`, `src/server/repos/staff.ts`), break-glass (`src/server/services/break-glass-account.ts`) and the synthetic account (migration 0144) insert directly and skip it. So "or an open invite" in §5 work item 2 is dropped: an invitee sets a password on `/staff/invite`.
- **Check A, accounts:** in `user.create.before`, after `socialSignUpAllowed`: refuse an unlisted address.
- **Check B, sign-in link:** in `deliver()`, `src/server/auth/magic-link.ts`: send only if the address is listed or already has an account (`accountForEmail`, `repos/staff.ts`, expects lower case). Never in the `before` hook: the answer or its timing would show it.
- Reset and recovery mails serve existing accounts; invite mails need an owner or admin. The only other mail a stranger can trigger is `application-received` from `/join` (closed, see 8).

## 2. Where a signed-out stranger reads shop data
| Where | Close it at |
|---|---|
| `/offers`, `/offers/[id]`, `/market`, `/market/[id]`, `/market/sellers/[code]` | `decide()` / `decideRouteGate` (`src/server/portal/gate.ts`, `decide.ts`): a `public` route with no principal goes to the closed page |
| `/s/[code]` | the page **and** `generateMetadata`, before `loadShopLanding` |
| `/t/[id]` | before the tag lookup (its redirect reveals the shop code) |
| `/sign-in?returnTo=/s/<code>` | `src/app/(public)/sign-in/page.tsx` prints the shop's name: skip `findActiveShopName` |
| Actions `offers-feed.more`, `offers-feed.near`, `market.listings.more`, `market.listings.near` | `execute()` in `src/server/actionTemplate.ts`: private + `public` + no principal → refuse, unless the action has `openWhilePrivate: true` |
| `/sitemap.xml` (lists every shop code) | return `[]` before the Redis read |
| `/robots.txt` | `Disallow: /`, no sitemap line |

- `openWhilePrivate: true` goes on six actions: password reset ×2, invite ×3, weekly unsubscribe. The two `/join` actions stay closed.
- Redis holds public shop data: check before reading it. The root layout calls `connection()`, so pages render per request.
- **Closed page:** one `/not-open` page (noindex) with a sign-in link carrying a `safeReturnTo` path, so a listed tester can still scan, sign in and join. Known and unknown codes get the same answer. Images on `cdn.` stay reachable by exact address (accepted).

## 3. Must stay open
- Pages: `/`, `/sign-in` (+ `/confirm`, `/link-expired`), `/staff/sign-in`, `/staff/invite`, `/staff/security`, `/staff/forgot-password`, `/staff/reset-password`, `/legal/*`, `/terms`, `/terms/shop`, `/privacy`, `/vulnerability-disclosure`, `/help`, `/install`, `/install/shops`, `/offline`, `/delete-account` (+ `/done`), `/account/recovery/*`, `/my-data/download`, `/email/weekly-unsubscribe`.
- APIs: `/api/auth/*`, `/api/sign-in/confirm`, `/api/health/{live,ready,worker}`, `/api/email/weekly-unsubscribe`, `/api/account/recovery/*`, `/api/data-export`, `/api/monitoring`.
- Files: `/manifest.webmanifest`, `/shop.webmanifest`, `/sw.js`, `/icons/*`, `/screenshots/*`, `/.well-known/*`.
- Synthetic checks load `/`, `/sign-in`, `/staff/sign-in` signed out and `/wallet`, `/offers` signed in: unchanged if the gate uses the real principal.

## 4. Settings and failure
- `SITE_ACCESS=private|open` in `infra/deploy/production.env`; secret `ACCESS_ALLOWLIST_PRODUCTION`, comma-separated.
- Absent or unknown setting: production → **private**; staging, local, test → open. Staging's file gets no line.
- List missing at deploy while private: `scripts/deploy-env.mjs` refuses, naming the key only. List blank or bad at run time: treated as empty, one error logged without the value; no new accounts, existing ones still sign in; the boot doesn't fail.
- Both keys go to the **web role only** (`env.ts` is shared with the worker and CLIs, so no "required" rule there). The secret also goes into the env step of `deploy.yml`. `moz-deploy` needs no change.

## 5. Privacy and enumeration
- Compare exactly after trim and lower case; plus and dot forms are **not** folded.
- The same "check your inbox" for everyone; the check runs after the response.
- The refusal has its own `code`, mapped in `src/lib/customer-admin.ts` and in `link-confirm.ts` / `link-expired`, or the person sees a misleading message.
- Logs: a reason and a count only; no address, no hash, no audit row. Never print a single address in a workflow (GitHub masks the secret only as a whole).

## 6. Rollback and opening
- A rollback keeps the last deployed settings, and a release without this code ignores them and is open: never roll back past the first release that has it.
- Opening: `SITE_ACCESS=open` and a deploy, then delete the secret. Changing the list needs a deploy; removing an address ends no account or session (use the admin block). A `progress/TEMPORARY.md` line.

## 7. Traps and tests
Traps: not in `src/proxy.ts` (its matcher skips prefetch requests, and actions can be posted to an open page) · a layout check alone isn't enough (client navigation doesn't re-run it) · never judge on a cookie being present; `currentPrincipal()` also drops expired staff sessions.

1. Unit: mode per `APP_ENV` (absent, bad value); list parsing (blank, bad entry, case, plus form); deploy script (secret missing; never in worker or staging output).
2. Integration: unlisted link request → same answer, no mail; unlisted verify and Google callback → no `users`, `accounts` or `sessions` row; listed → works; existing unlisted account → link sent; a link issued before the lock → no account.
3. Integration: staff invite, admin invite, break-glass and synthetic session work while private.
4. Authz: every `public: true` action refused signed out unless flagged, in a loop over all of them, so a new one is closed by default.
5. E2E on a production build, private: every address of section 2 signed out, with a stale cookie, with `next-router-prefetch: 1`, as an RSC request and as `/%6Fffers`: no shop name in body or metadata; known and unknown codes answer alike; signed in works.
6. The same addresses with the lock off: unchanged (staging's proof).

## 8. Defaults taken, talha.syed can overrule
1. Shop applications on `/join` are closed while private (they store a stranger's details and send a mail); our own shops come in by invite.
2. `/sign-in` says "Moz Rewards is open by invitation for now" to everyone while private, or unlisted people wait for a mail that never comes.

## 9. Steps
**A** settings, list, helper, checks A and B with tests 1 to 3 (without the deploy script). **B** closed page, gates, actions, sitemap, robots, sign-in line, tests 4 to 6. **C** deploy script, `production.env`, `deploy.yml`, RUNBOOK, TEMPORARY, `gate:task`, full security review.

## 10. Security review of steps A and B (29 Dec 2026): PASS

`f08278612` and `8e5520031`: no BLOCK, HIGH or MEDIUM. `/%6Fffers` answering 404 while locked is accepted: it gives no data. Three LOW, for the follow-ups (work pool W6), none blocks the release:
1. `src/app/(public)/not-open/page.tsx`: a signed-in person who opens `/not-open` (bookmark, Back) is told to sign in; redirect to `returnTo` when there is a principal.
2. `src/app/(public)/s/[code]/page.tsx`: the way back drops `join=1`, so the join sheet doesn't open after signing in; keep it when it is exactly `1`.
3. `tests/e2e/private-site.spec.ts`: post one closed action (`offers-feed.more`) signed out over HTTP.

Before production is called private: accounts made before the lock keep working, listed or not, so look at production's users first (step 7.7 of `production-first-deploy.md`).
