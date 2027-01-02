# Security — Moz Rewards

Target: guided by **OWASP ASVS 5 Level 2**, OWASP Top 10, OWASP API Security Top 10. Treat this file as a checklist: each item is implemented, tested and ticked in the phase where it first applies (see PHASES.md). Run `/security-review` after every task group touching server code.

Ticked only with evidence (test name or command); unticked items are open.

Sections: [1 Threat model](#1-threat-model) · [2 Authentication](#2-authentication) · [3 Authorisation](#3-authorisation) · [4 Input, output, injection](#4-input-output-and-injection) · [5 Sessions, CSRF, headers](#5-sessions-csrf-and-headers) · [6 Abuse and rate limits](#6-abuse-and-rate-limits) · [7 Data protection](#7-data-protection) · [8 Files](#8-files-and-uploads) · [9 Third parties and AI](#9-third-parties-and-ai) · [10 Supply chain and CI](#10-supply-chain-and-ci) · [11 Infrastructure](#11-infrastructure) · [12 Logging and incidents](#12-logging-audit-and-incidents) · [13 Pre-launch](#13-pre-launch-checklist) · [14 Library security configuration](#14-library-security-configuration) · [15 Large-organisation controls](#15-large-organisation-controls)

---

## 1. Threat model

Top risks, in order:
1. **Cross-shop data access** (BOLA/IDOR): staff of shop A reading or changing shop B's customers, requests, offers.
2. **Points fraud**: fake requests, staff collusion, replayed approvals, game score cheating, referral farming.
3. **Account takeover**: magic-link interception, session theft, weak staff/admin credentials.
4. **Marketplace abuse**: scams, illegal items, scraping seller phone numbers.
5. **Data exposure**: phone numbers, emails, birthdays in logs, exports, share cards, error messages.
6. **Supply-chain**: compromised npm packages.
7. **Availability**: abusive traffic on public endpoints (scan pages, offers feed).

## 2. Authentication

- [x] Customers: Google OAuth (state + PKCE) and email magic links (single-use, 15 min, bound to the requesting browser where the library supports it; constant-time compare; invalidated on use).
- [x] Magic link opens a confirm page; the token is consumed only on POST from that page (mail scanners pre-fetch links with GET). A GET never consumes or invalidates the token.
- [x] Staff and admins: email + password (Argon2id, min 12 chars, breached-password check via k-anonymity API) **and** mandatory TOTP 2FA or passkey. Recovery codes: 10, single-use, stored **encrypted** with the key derived from `AUTH_SECRET` (Better Auth limitation: it stores them encrypted, not hashed) and compared in constant time. Decision recorded in DECISIONS; revisit if the library adds hashing.
- [x] Staff 2FA enrolment is tied to a single-use invite (built before P2 staff invites). An account cannot enrol a second factor with the password alone.
- [x] Admin sign-in requires 2FA every session; optional IP allowlist via env.
- [x] No account enumeration: identical responses/timing for known and unknown emails.
- [x] Login throttling per account and per IP (exponential backoff after 5 failures); lockout notifications by email.
- [x] Lockout cannot be used for denial of service: when an account is locked, the next attempt requires a Turnstile challenge instead of a flat refusal; repeated failures from one source lock by account + IP, not the account alone. Every lockout raises an alert.
- [x] Second-factor failures (TOTP, recovery code, passkey) are counted per user and throttled like password failures. A passkey **sign-in** has no password step before it, so its failures lock by account + IP, never the account alone; every refused passkey gets the same answer, and its counter must increase (0 → 0 aside, synced passkeys); the stored counter never goes down (a trigger). A passkey belongs to one account: one that is already registered, to anyone, is refused like any failed registration.
- [x] Re-authentication (2FA) for sensitive actions: changing staff roles, exporting customer lists, deleting a shop, admin team changes.
  - **Owner invites:** inviting a shop owner, or sending that invite again, from the shop's team page needs the step-up too, as either grants the owner role (W6). So does an admin's re-send of a shop's first owner invite from its application, bound to that application (P5-14).
  - **Resending links from the System page (P5-14):** an admin owner's retry of a failed mail job that makes a new link into a staff or admin account (invites, two-step reset, password link) needs the step-up, bound to that failed job. Discarding one, and retrying any other job, needs none.
  - **Customers' phone numbers (P5-14):** letting a staff member see them needs the owner's step-up: on the team page, in an invite, and when such an invite is sent again. Turning it off, or saving a member who already has it, needs none. That code counts for phone numbers only, never for an owner invite, a role change or a transfer, and the other way round.
  - **Other admin owners are told by email** when an admin owner is invited, made, demoted or removed: every active one except who did it and who it is about (W6).
- [x] Sign-out all devices; session list in Me and in dashboard.
- [x] Session lifetimes: staff sessions have an **absolute** limit of 12 h from sign-in, admin sessions 2 h from sign-in, checked on every request (activity never extends them). Customer sessions expire after 30 days idle.
- [x] Staff and admin sign-ins (success and failure) are audit-logged (§12).
- [x] **Two-step reset for a shop team (P5-14):** a shop owner or staff member who lost every second factor is reset by an admin **owner** on the shop's page, after an identity check (RUNBOOK §63) and a step-up bound to that person at that shop. It removes their authenticator, backup codes, passkeys, trusted devices and sessions, and changes nothing else. Then:
  - **The password alone opens nothing:** an active team member with no confirmed second factor gets a session from their password only in the browser that holds their own open 24 h link, and that session can only enrol. Their password can't be changed until they have enrolled. The link works only for that person, at that shop, while they are active, and never for an admin.
  - **Past members:** someone removed from the team before they enrolled again signs in with their password as any former member does: it reaches their own customer account, no shop. Email link and Google stay refused to former members, so the password is their only way in (the narrower rule is a FOLLOWUPS line, P5-14).
  - **Told every time:** the person (the link), the shop's other owners, the other admin owners and both developers. The audit log keeps both answers of the identity check, every refusal with its reason, and each step of the enrolment.
  - **Never both from one mailbox:** see "Forgotten password" below.
- [x] **Forgotten password of a shop team member or an admin (P5-14, `docs/plans/fu-A-pwreset.md`):** a link by email to choose a new password. The library's own reset endpoints stay blocked (404).
  - **Who:** shop owners and staff ask for it themselves on `/staff/forgot-password`. An admin (any `admin_members` row) never can: another active admin **owner** sends the link from `/admin/team`, never to themself. An admin owner can also send one to an active member of a shop's team from that shop's page (someone who owns another shop: from that shop's page; someone who is also an admin: from the Team page). Each needs an identity check (RUNBOOK §64) and a step-up bound to that person. Support, moderators and finance can't. Nobody gets one while blocked, erased or with a deletion pending, without a password (a reset never adds one), or as a removed admin; the break-glass account and customers never do.
  - **Two-step is never skipped:** using the link signs nobody in and changes no authenticator, backup code or passkey. It ends every session, trusted device and half-finished sign-in of the account; signing in then takes the new password **and** the code. An account with no confirmed second factor gets no link. The one exception is an active shop member whose two-step was reset more than 72 h ago and who never set it up again: they may choose a password, which opens nothing until an admin resets their two-step again.
  - **The link's mail goes through Resend only, never Brevo:** Brevo rewrites links to count clicks, so the token would pass through its server (DECISIONS 25 Dec, H-116, T-35). While Resend fails, no link goes out; the page's answer stays the same.
  - **One mailbox never replaces both factors within 72 h**, checked in the database when a link is asked for, mailed and used. (1) No password link while a two-step link is open, or for 72 h after one was made, whatever became of it. (2) No two-step reset for 72 h after a **used** password link, of a shop member or an admin. (3) In those 72 h no second factor can be enrolled under any invite, and an invite can be accepted only with a second factor confirmed before the reset. There is no faster way, and no second admin's approval. What is left: someone who holds the mailbox **and** gets an admin owner to reset the two-step (fooled or rogue) can take the account over after 72 h, with notices to others at each step.
  - **The link:** 32 random bytes, stored only as a SHA-256, made when it is mailed, so it is never in a queue, a log or the audit log. It works once, for 30 minutes; a used link or a two-step reset ends every open one. It goes only to the mailbox of the person on the link's own row, and no admin sees it. The token follows the `#`, so it is in no request but the one that uses it; both pages are `no-store`, `no-referrer` and `noindex`. **Never put Turnstile or any other third party's script on `/staff/reset-password`:** it could read the token from the address.
  - **Same answer for every address:** the security check and the limits (§6) come first; who the address belongs to is looked up after the response. A dead link has one answer, whatever the reason; the reason is in the audit log only.
  - **Told when it is used:** the person every time, the other active owners of their shops, the other admin owners for an admin, and both developers for a shop owner or an admin (`auth.password_reset`, with who sent the link). A link that is only sent is on the audit log, and nobody but the person is told.

## 3. Authorisation

- [x] Central policy functions in `src/server/authz`: `requireCustomer()`, `requireShopRole(shopId, roles)`, `requireAdminRole(roles)`. Every server action and route handler calls one before any data access.
- [x] Repositories require a scope parameter; no `findById(id)` without `shopId`/`userId`.
- [x] Deny by default; explicit allow per action. Staff per-award limit enforced server-side.
- [x] **Authorisation test matrix** (`tests/authz/`): for every action/route, assert anonymous, customer, staff of another shop, staff (own shop), owner, each admin role → expected allow/deny. Mandatory in CI.
- [x] Public IDs are unguessable (UUIDv7 internally, random codes publicly); never rely on obscurity for access.
- [x] "View as shop" for admins is read-only, time-limited, bannered and audit-logged.
- [x] **Row-Level Security is mandatory** (built in P0, before any P1 table): policies on every shop- and user-scoped table. The scoped-transaction helper sets `SET LOCAL app.shop_id / app.user_id / app.scope` (transaction-scoped, so a transaction-mode pooler can be added later with no code change).
- [x] RLS is **forced**: every scoped table has `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`, so a connection that happens to be the table owner is still filtered (only superusers and `BYPASSRLS` roles skip RLS). Seeds and backfills that must cross shops run as `moz_worker` or under an explicit scope, never by relying on owner privilege. The owner also inherits no role at rest (P5-07): it holds the NOLOGIN definer-owner roles with ADMIN and SET only, so migrations can hand objects over, and inherits their rights only while `migrate.ts` runs (bootstrap.sql's last step; DECISIONS 15 Dec "P5-07 step B finding fix"). It could still `SET ROLE` to one of them or disable RLS on its own tables: the wall for that is that the owner URL exists only in the one-off migrate container (§11).
- [x] The migration checker fails a scoped table without RLS, without `FORCE ROW LEVEL SECURITY` or without a policy; a test with negative fixtures proves each case fails.
- [x] The web app refuses to boot when connected as the owner role or a superuser (§11).
- [x] The web DB role `moz_app` has no `BYPASSRLS`. The identity layer (Better Auth, role lookups before a scope exists) uses `moz_auth`: no `BYPASSRLS`, granted only the identity tables (of `users` it updates only the columns sign-in and enrolment write), a read of `shop_staff`/`admin_members` and append-only audit/outbox (P0-20). System jobs that sweep across shops use the worker role `moz_worker` (`BYPASSRLS`, created by us as superuser on the self-hosted Postgres) under `SystemScope`, and each run is audit-logged.
- [x] Cross-shop admin reads use `AdminScope` and write an audit row per read.
- [x] The authz matrix includes a "bypass the app filter" test per shop-scoped table: a query without the app-level scope filter, run as `moz_app`, returns no rows from another shop (RLS alone blocks it). A new shop- or user-scoped table without a policy fails CI. P5-07 only verifies.

## 4. Input, output and injection

- [x] Zod validation on every input (body, params, query, headers used); strict schemas (`.strict()`), length limits on all strings, numeric ranges.
- [x] Drizzle query builder / parameterised SQL only; no string-concatenated SQL.
- [x] React escaping; **no** `dangerouslySetInnerHTML` except sanitized, admin-authored rich text (DOMPurify) — preferably none.
- [x] Redirect/return URLs validated against an allowlist of internal paths.
- [x] No server-side fetching of user-supplied URLs (Google Business link is stored and displayed only, never fetched).
- [x] Email templates escape all user data; no user data in email headers.
- [x] CSV exports protected against formula injection (prefix `'` for cells starting with `= + - @`).

## 5. Sessions, CSRF and headers

- [x] Session cookies: `__Host-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`, rotated on sign-in and privilege change; lifetimes per §2 (customers 30 days idle; staff 12 h and admins 2 h absolute from sign-in).
- [x] CSRF: Server Actions' built-in origin check + `SameSite`; Route Handlers that mutate verify `Origin` header against allowed origins. One exception by design: the weekly owner email's RFC 8058 one-click endpoint (`POST /api/email/weekly-unsubscribe`) has no Origin check, since mailbox providers POST it from their own servers; it reads no cookies or session, and its signed token (HMAC-SHA256, 60 days, one shop + one owner) is the only authority (DECISIONS 7 Dec "weekly email one-click unsubscribe"). A second named exception: a file route's **Try again** (`?retry=1` on the invoice, credit-note and receipt download GETs) may queue one regeneration job from a GET; it counts only when the request asks for JSON (a navigation can't) and its `Sec-Fetch-Site` is absent or `same-origin`, under the route's own authz, per-user retry limit and single-press claim (`src/server/services/file-jobs.ts` `wantsRetry`; DECISIONS 13 Dec "P4-10 step A4" item 5; P5-07, FOLLOWUPS L378).
- [x] Middleware is `proxy.ts` (Next 16). It sets headers and request IDs only. Authorisation never relies on it: every action and route handler calls `src/server/authz` itself (§3).
- [x] Incoming `x-request-id` is validated: kept only when set by the trusted proxy and well-formed (strict charset, bounded length); otherwise a new ID is generated. A client-chosen or malformed value is never reflected into logs or headers.
- [x] Prefetch requests (RSC/router prefetch) still receive the static security headers (HSTS, nosniff, Referrer-Policy, Permissions-Policy, COOP, frame-ancestors). A test asserts this.
- [x] CSP and caching: HTML is never cached at the CDN or any shared cache, so a nonce is never reused. Every page, including the shop landing `/s/[code]` and the offers feed, renders per request with the nonce CSP below; those two pages cache their data in `redis-cache` (60 s), not their HTML. The CDN caches only static assets and `cdn.` images (ARCHITECTURE §5). A test asserts a fresh nonce per request and a non-shareable `Cache-Control` on both pages. Decided and tested in P1-02.
- [x] Security headers (set in `proxy.ts` / config): strict CSP with per-request nonces (`default-src 'self'`; scripts nonce-based; `img-src` self + cdn + data/blob; `connect-src` self + required APIs; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`); HSTS (`max-age=63072000; includeSubDomains; preload`); `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; `Permissions-Policy` (camera=self and geolocation=self on every page, others off; the browser keeps the policy of the page it loaded, so a scanner-only camera rule refuses the scanner opened from another page, KI-388; only `src/features/scan/camera.ts` asks for the camera, kept by a unit test); `Cross-Origin-Opener-Policy: same-origin`.
- [x] `/dev/*` routes return 404 in production.

## 6. Abuse and rate limits

Redis sliding-window limits (per IP + per user where signed in). Defaults:

| Endpoint | Limit |
|---|---|
| Magic link request | 5 / hour / email, 20 / hour / IP |
| Staff/admin login | 10 / 15 min / IP, backoff per account |
| Play reviewers' sign-in (W7, `/sign-in/review`) | 5 / 15 min / IP (an IPv6 /48: 50); fails closed; over it the same 401 as a wrong code; one audit row per address and window |
| Points request | 5 / day / customer / shop, 1 pending |
| Review help | 5 / day / user (admin owner sets 1–20; per London day, fails closed) · route 20 / h / user |
| Reveal seller number (P4-03) | 20 distinct listings / London day / user (Redis day set, the DB definer counts again), Turnstile (`action=reveal`) from the 6th, a same-day repeat free · 60 distinct listings / London day / IP (unknown IP: one strict bucket of 15) · burst 10 / min / user and 100 / h / IP · all fail closed (503 + `Retry-After`; daily limit 429 with `Retry-After` to London midnight); answers `private, no-store`, `Vary: Cookie` |
| Confirm 18+ (P4-03) | 10 / h / user, fails closed (503 + `Retry-After`); an under-18 answer locks the question for 12 months (support can clear it) |
| Hide / show the listing's number (P4-03) | the listing write limit, 30 / min / user, fails closed |
| Clear an under-18 answer (admin, P4-03) | 30 / h / admin (Owner, Support), fails closed; audited with a reason code |
| Create listing | 3 active, 10 / day |
| Report a listing, seller, offer or feedback (P4-04) | 10 / UTC hour and 30 / London day / user, counted only when a report is new (a repeat of an open report, or a refused one, gives its place back) · burst 20 / min / user before the Turnstile check · Turnstile (`action=report`) on every report · all fail closed (503 + `Retry-After`; at the limit 429 with `Retry-After` to the next hour or London midnight) |
| Appeal a moderation decision (P4-04) | 3 / London day / user (one appeal per action, within 30 days) · burst 10 / min / user · fail closed (503 + `Retry-After`; at the limit 429 to London midnight) |
| Moderation decisions (P4-04: decide, appeal decide, open on sight) | 120 / min / admin (Owner, Moderator), fails open (429 with `Retry-After`); every decision is audited (`moderation.decide`, `moderation.appeal_decide`, `moderation.on_sight_open`) |
| Moderation review photos (P4-04, `/api/admin/moderation/photo`) | 300 / min / admin (Owner, Moderator), fails open (read-only; the item page view is the audited read); answers `private, no-store` |
| Offer claim | 20 / day / user |
| Registration form | 5 / hour / IP + 3 / 24 h / email + Turnstile |
| All `/api/auth/*` and `/api/sign-in/confirm` (blanket, one shared bucket) | 100 / min / IP on every auth request, a malformed one too, in addition to the per-route limits above; fails closed (sign-out open) |
| Second factor (TOTP / recovery code) | Counted per user; backoff after 5 failures |
| Step-up confirmation, every purpose (P5-14) | 20 / min per person and purpose, for a code and for both passkey calls; fails closed (503). On top of the second-factor backoff above |
| Two-step reset of a shop member (P5-14) | 5 / hour and 10 / 24 h per admin owner, 3 / 24 h per person, 20 / 24 h platform-wide; all fail closed (503). The database counts the 24 h ones again, so they hold without Redis. The person's and the platform's count only once the step-up is spent |
| Password link, asked for on the sign-in page (P5-14) | Turnstile (`action=password-reset`) on every request · 10 / h and 20 / 24 h per IP (unknown IP: one strict bucket) · 3 / h per address and IP · 10 / 24 h per address, known or not · all fail closed (503). The database counts again, for real accounts: 10 / 24 h per person and 100 / 24 h for everyone together, with an ops alert at the 40th, 60th, 80th and 100th. "We couldn't send you a link" mails: 1 / 24 h per person and 20 / 24 h in all, none while Redis is down |
| Password link, sent by an admin owner (P5-14) | 5 / h per admin owner, refused tries included, fails closed (503). Counts towards none of the limits above and stops at none of them |
| Choosing a new password with a link (P5-14) | 10 / 10 min per IP, fails closed (503); no Turnstile (no third party's script on that page) |
| SSE connections | Per-user and per-shop open-stream caps (ARCHITECTURE §7) |
| Upload URL requests | Per-user limit on presigned URLs (shop files 30 / 10 min, listing photos 20 / 10 min), fail closed · a shop's open uploads ≤ 20 per hour (`OPEN_UPLOADS_MAX`), and a customer's own ≤ 20 · **customer daily quota (P4-02): 30 files and 180 MB per account per London day** (listing photos; bytes = the size the URL signs; counted at issue, so an unused URL counts; one atomic Redis count, key kept ≥ 48 h); over it → 429 with `Retry-After` to London midnight, Redis down → 503 + `Retry-After`, nothing issued. Staff uploads for a shop keep the shop's limits and never touch a personal quota |
| Offer publish (P3-13 follow-up, DECISIONS 7 Dec) | 20 / 24 h / shop, counted after the publish rules and the banner check pass, fails open (429 with `Retry-After`); drafts and edits not counted |
| Offer banner render (P3-04) | 30 / 10 min / user, fails closed (503); with banner uploads, ≤ 50 offer banners no offer uses / shop / 24 h (`LIMIT_REACHED`); the open-upload cap applies too |
| Push subscribe / unsubscribe (P3-07) | 20 / 10 min / user each, fail closed (503 + `Retry-After`); ≤ 10 subscriptions per user (oldest dropped, under a per-user lock); endpoints only on the push services' hosts (security design MUST 2). A team account (suspended and former members and anyone still enrolling included) gets push on, re-bound or restored only once its second step is done (`requirePushAccount`; refused, the browser drops the subscription it holds); the dispatcher also skips a team account's session without its second factor at the send and for the marketing cap (`sessionTakesPush`), so a device tied before this rule gets nothing; turning push off is open to every signed-in user (P5-14) |
| Offline Wallet copy (P5-02, `GET /api/me/wallet-snapshot`) | 120 / h / user, 240 / h / IP, fails open (read-only, own data) |
| Push restore after the browser cleared its storage (P5-02) | 20 / 10 min / user for the question and 20 / 10 min / user for the restore, fail closed (503 + `Retry-After`); only with the `moz-push` cookie of this very session (HttpOnly, `__Host-` on https, 30 days, a one-way tag of the session id); replaces this session's own subscriptions, never moves another's |
| Notification preference writes (P3-07) | 30 / min / user, fail closed (503 + `Retry-After`) — the settings screen's category and per-shop opt-in switches, and the one-tap "Get offers" card (`acceptShopMarketingAction`, fix-qa-1212; same budget) (mute keeps its P1-09 limit, 60 / h) |
| Notification inbox writes (P3-07) | 120 / min / user, fail closed (503 + `Retry-After`) — opening a row (mark read) and Mark all read; only the caller's own rows |
| Stack the Gold start / score submit (P4-07) | 60 / h / user each, fail closed (503 + `Retry-After`; the client offers offline practice, not recorded, or keeps the score for one retry); one open game per user (a start supersedes); rewarded plays per user per UK day = the platform setting (10), counted at start (DB) |
| Stack the Gold leaderboard opt-in switch (P4-07) | 30 / 10 min / user, fails closed (503 + `Retry-After`) |
| Stack the Gold leaderboard read (P4-07) | 120 / min / user, fails open (read-only, members of the shop only) |
| Fraud monitor flag writes (P4-08) | 60 / h / admin across every flag action (dismiss, confirm, reverse, suspend, contact, void, retry), counted before the flag is read; fails closed (503 + `Retry-After`) |
| Fraud monitor list and detail reads (P4-08) | 300 / min / admin, fails open (read-only, admin-only; each page and detail still writes its `admin.read` row) |
| Content settings saves (P4-09: categories, keywords, allowed phrases, review chips, banner template texts, Stack the Gold platform settings) | 60 / h / admin across every save (Owner, Moderator; game settings Owner only), counted after the value passes its schema, fails closed (503 + `Retry-After`); burst 20 / min / admin per action; a save from a stale version is refused ("Changed elsewhere"); every save is audited (`content.setting_update`, `game.platform_settings_update`) |
| Platform broadcasts (P4-09: create, cancel) | create: 10 / day / admin owner, counted after the draft passes its rules, fails closed (503 + `Retry-After`); at most 5 broadcasts waiting to send platform-wide (counted and inserted under one advisory lock); a TOTP step-up bound to the exact normalised content (sha-256 of title, body, send time, banner days); no link-like text (URLs, `www.`, domains, emails, phone numbers), refused by the service, control/bidi characters and `http(s)://`/`www.` also by DB CHECKs; every create raises the `broadcast.scheduled` ops alert; burst 20 / min / admin per action (create, cancel, step-up); any admin owner may cancel before the send time (database clock); every create, cancel and send is audited (`broadcast.scheduled`, `.cancelled`, `.sent`); the `broadcasts_paused` flag stops every send |
| Stack the Gold reward settings save (P4-07) | the Loyalty settings limit, 30 / h / user (owner), fails closed |
| Redeem / claim code confirm | Per staff member and per shop attempt limit; backoff on repeated misses |
| Weekly email one-click unsubscribe (`/api/email/weekly-unsubscribe` + its page's button) | bad or expired token 20 / min / IP; valid token 20 / h per shop and mailed token (its `iat`; DECISIONS 9 Dec "P3-14 L"); both fail closed (503 + `Retry-After`) |
| Public shop lookup `/s/[code]` | 60 / min / IP (our Redis limiter; 429 with `Retry-After`); Cloudflare free rate-limit rule only as a backstop |
| Public offers pages `/offers*` (P3-05) | 300 / min / IP, prefetches included, fails open (429 with `Retry-After`) |
| Public pages | Per-IP Redis limit (fails open) + data cache in `redis-cache`; Cloudflare free rate-limit rule as the backstop |

- [x] Limiter fail modes when Redis is unreachable: auth and money endpoints (sign-in, magic link, 2FA, points request, approve, redeem, claim confirm) fail CLOSED with a friendly 503 and `Retry-After`; public reads fail OPEN with Cloudflare rules as the backstop. Both have tests.
- [x] Client IP comes only from `TRUSTED_PROXY` handling. In staging and production, an "unknown" client IP is one strict shared bucket, never a bypass.
- [x] Redemption and claim codes (6 chars Crockford base32, ~30 bits, crypto-random) are single-use, confirmable only within the issuing shop, and every wrong code counts towards the per-staff and per-shop attempt limit. The limit is set so the chance of guessing any live code in that shop stays below 1 in 1,000,000 per day; a test asserts the limit.
- [x] Turnstile on registration, magic-link request, password-link request, reveal number (after 5/day), report forms, and the next attempt on a locked account (§2).
- [x] Fraud rules (PRODUCT.md §16) run as jobs after awards, game scores, referrals and far-from-shop requests, plus a 5-minute device-signal sweep (P4-08); none blocks the action that triggered it, and no flag acts on anyone until an admin reviews it (RUNBOOK §38).
- [x] Game scores validated server-side (min duration per score, max score rate); rewards capped.
- [x] Member QR encodes a short-lived token, encrypted and MAC'd (AES-256-CTR + HMAC-SHA256, encrypt-then-MAC, two HKDF subkeys of `MEMBER_QR_SIGNING_KEY`; 5 min, refreshed on screen every 4), never the raw member ID (P1-14).

## 7. Data protection

- [x] TLS 1.2+ everywhere; HSTS preload.
- [x] Encryption at rest: R2 encrypts by default; backups are encrypted by us before upload (§11, ARCHITECTURE §9). VPS disk encryption is not assumed, so the most sensitive fields use **field-level encryption** (AES-256-GCM, key ID stored with each value for rotation) for phone numbers (customers and listings); HMAC-SHA256 blind index for lookups.
- [x] Keys are separate per purpose: Better Auth secret; field-encryption data key (with key ID); QR HMAC key; VAPID keys — each its own secret, never reused. Keyed hashes of personal data (phone blind index, email key, log/IP hash) use **HKDF-SHA256 subkeys** of `BLIND_INDEX_KEY`, one per purpose (src/server/security/keys.ts), never the master key itself; accepted trade-off (human decision, 10 Nov 2026): a leak of `BLIND_INDEX_KEY` exposes all three hash uses, and rotating it rebuilds the phone lookup index. Boot fails if two secrets are equal.
- [x] **Secrets handling.** Developers' laptops hold dev-only keys. Staging and production secrets live only in GitHub secrets (the environments `staging` and `production`, `main` only; the old repository-wide copies, which no workflow reads, are deleted in RUNBOOK §67 step 7), in root-only files on the host written by the deploy job, and in the developers' password manager — never elsewhere on disk, never in the repo. Staging and production keys are generated separately (no shared values).
- [x] **Secret inventory** (P0-19, B4). Every staging/production secret, generated separately per environment (never copied between them):

  | Secret (env var) | Generated by | Lives in | Notes |
  |---|---|---|---|
  | `AUTH_SECRET` | `openssl rand -base64 48` | GitHub secret → host env file (root, 0600) · password manager | Rotation signs everyone out |
  | `DATA_ENCRYPTION_KEY` (+ `DATA_ENCRYPTION_OLD_KEYS` during a rotation) | `openssl rand -base64 32` | same | Never rotated in place: new key (its id is derived from the key) + old key kept decrypt-only + `pnpm keys:reencrypt` (P1-04, RUNBOOK §18); old key kept in the password manager until the last backup sealed with it expires |
  | `BLIND_INDEX_KEY` | `openssl rand -base64 32` | same | Also derives the email-key and IP-hash keys (src/server/security/keys.ts); rotation = new key, deploy, then `pnpm keys:rehash` makes the phone lookup values again (P5-14, RUNBOOK §62); what it does to every other purpose is in src/server/security/key-rotation.ts |
  | `MEMBER_QR_SIGNING_KEY` | `openssl rand -base64 32` | same | Rotation invalidates printed/saved member QR codes |
  | `DATABASE_URL` (`moz_app`) / `DATABASE_URL_AUTH` (`moz_auth`) / `DATABASE_URL_WORKER` (`moz_worker`) / `DATABASE_URL_MIGRATIONS` (owner) | `moz-deploy init-env` on the host (role passwords, hex; the owner's is the GitHub secret `DB_OWNER_PASSWORD_<ENV>`); the deploy writes the URLs (RUNBOOK §58) | host env files only; the worker URL only in the worker/CLI containers; the owner URL only in the one-off migration container | Each process refuses to boot if a pool's role is the owner, a superuser, or bypasses RLS where it must not (P0-20) |
  | `REDIS_URL` (password, `rediss://`) | `moz-deploy init-env` on the host (passwords + ACLs); the deploy writes the URL | host env file | Boot refuses no password / no TLS / no key prefix |
  | `ACCESS_ALLOWLIST` (production only, while it is private; T-28) | human (H-144) | GitHub secret `ACCESS_ALLOWLIST` (environment `production`) → web env file only · password manager | Personal data, not a key: never printed or logged; deleted when production opens (RUNBOOK §65) |
  | `EMAIL_API_KEY`, `EMAIL_FALLBACK_API_KEY` | human, in Resend / Brevo (H-04) | GitHub secret → host env file · password manager | Sending-only scope |
  | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | human, in R2 (H-08), bucket-scoped | same | One token per bucket |
  | `GOOGLE_CLIENT_SECRET` | human, Google Cloud (H-28), separate staging/production clients | same | |
  | `TURNSTILE_SECRET_KEY` | human, Cloudflare (H-20) | same | Cloudflare's public test secrets are refused outside local/test |
  | `SENTRY_DSN` | Sentry project (P0-13) | same | Low sensitivity (write-only), still not committed |
  | `HEALTH_TOKEN` | `openssl rand -base64 32` (P0-13) | same | Unlocks only the per-check detail of `/api/health/ready`; rotation needs the deploy scripts updated too |
  | `VAPID_PRIVATE_KEY` / `VAPID_PUBLIC_KEY` (+ `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, the same public key) | Claude (P3-07): P-256 pair (`generateVapidKeys`), set with `gh secret set` from a file it deletes, never printed | GitHub secret → **worker** env file only (the web boot refuses the private key) · the public key also as the image build arg | Base64url; boot checks the pair and refuses a private key equal to another secret; not readable back from GitHub, so a lost key is rotated, never recovered (RUNBOOK §24); rotation makes every device re-subscribe on its next visit |
  | `REVIEW_CODE_SHA256` (W7; production, and staging for a test) | Claude: SHA-256 of a 32-character random code, set with `gh secret set` from a file it deletes | GitHub secret `REVIEW_CODE_SHA256_<ENV>` → web env file only · the code itself only in the password manager and the Play Console | Not the code, so a leak signs nobody in; missing or malformed = the reviewers' sign-in is off (a boot log line, never a failed start, and never a failed deploy except what RUNBOOK §65 refuses for every secret; set, rotate, remove: RUNBOOK §66); rotating it doesn't end a session made with the old code (up to 2 h), so: switch off, wait one health-job run (about a minute), rotate, switch on; rotated after an alert, a suspected leak or a change in who can open the Play Console |
  | Backup OpenPGP **private** key | human (H-26) | password manager only, never on the VPS | The public key is not a secret |
  | Synthetic checks' staging login (`synthetic-auth`, + its bcrypt hash `SYNTHETIC_AUTH_HASH` in Caddy's env) | `moz-deploy` on the host (P5-12 step D: `openssl rand`, `caddy hash-password` on stdin) | `/etc/moz/staging/secrets/` (root, 0600); handed only to the one-off synthetic run (`SYNTHETIC_BASIC_AUTH`), never a long-running env file; never on production | Its own basic-auth user, so the developers' staging password never sits on the host; the app account the checks sign in with can only load pages (every action is refused, `SYNTHETIC_USER_ID`), so a leaked session of theirs changes nothing; rotate: delete both files and redeploy (RUNBOOK §52) |

  Rules that make the list hold: `.env*` except `.env.example` is git-ignored and gitleaks runs on every commit and in CI; a developer's `.env.local` holds only values `pnpm setup:env` generated (or dev-only provider keys); the deploy job writes the host env files from GitHub secrets and never echoes them (`::add-mask::`, no `set -x`); `docker inspect`/logs never print env values (pino redaction, SECURITY §12). A suspected leak follows the key-leak runbook (P0-13 RUNBOOK.md): rotate first, then investigate.
- [x] Claude never sees a staging or production secret. No task, script or HUMAN_TASKS step asks a human to paste one into chat; a human enters it directly into GitHub secrets or the password manager. Public keys (the backup OpenPGP public key, VAPID public key) are not secrets and may be shared.
- [ ] Rotation runbook for every key (in `docs/RUNBOOK.md`) and a tested re-encryption job that moves all encrypted fields to a new key ID (built in P1-04, verified in P5-07).
- [x] Data minimisation: birthday stored as day+month only; no precise location stored; listing area not full address.
- [x] The ledger holds no PII: subject is the membership ID only; no names, emails, phones or free text in any ledger column.
- [x] Share cards, exports and logs never contain phone, email, member ID or tokens.
- [x] Data export (JSON/CSV) and deletion workflows (PRODUCT.md §17); deletion anonymises the user and customer profile; ledger and audit rows stay (pseudonymous).
- [x] Retention follows the schedule in COMPLIANCE §2 (each data type has a removal job and a test). Audit logs are removed only by dropping whole monthly partitions.
- [x] Backups (nightly dumps, WAL and base backups) are encrypted on the host before upload with one backup OpenPGP public key (wal-g supports OpenPGP, not `age`); the private key is never on the VPS (password manager only). Backups go to a dedicated R2 bucket with its own bucket-scoped token, retained 35 days (Backblaze B2 until H-102, T-1). R2 has no write-only token, so each dump is written once (`If-None-Match: *`) and checked by size and MD5 ETag after upload, and two bucket lock rules keep `<env>/dumps/` and `<env>/wal/` (WAL segments + base backups) from being overwritten or deleted for 30 days, so a host or Postgres-container compromise using the backup token (Object Read & Write) can't erase either the dumps or point-in-time recovery (security review 17 Dec HIGH 2, decided (a) by talha.syed, DECISIONS "C-232"). Every nightly run checks that both locks still refuse a delete (a daily canary object in each folder: today's, and the one of 29 days ago when there is one; a delete that succeeds fails the run and writes `backup:dump-failed`, after the good dump's own `backup:dump`; the rest of the night's work is still done). The host records the date of each canary it uploads and the run also fails when one of the last 29 days is gone from the bucket, or was uploaded on another day than its name says (R2's own upload time): deleted and uploaded again, or planted ahead. So a rule cut to fewer days is noticed by the night's run when the canary of 29 days ago is there (its delete goes through) or when a recorded canary was deleted and not uploaded again by the end of the day after its date (UTC; a run may go past midnight). What that doesn't show: a shorter rule in a host's or bucket's first 29 days, or on a day whose canary of 29 days before was never made, unless a recorded canary was deleted; dumps or WAL deleted under a shortened rule while the canaries are left alone and the rule is put back before the next run; the canary of 29 days ago deleted and uploaded again since the last run (this script does that itself when its delete goes through); deletions from before a host was rebuilt or its record was lost (the record then starts from what the bucket still lists; a day with dumps but no canary fails the run when it is 29 days old); and anything once somebody has root on the host, who can change the record. A refused wal-g re-push (a segment R2 stored but whose answer was lost: a crash, a network drop or a timeout) makes `archive_command` fail and Postgres retry, and `health.backup` alerts on it (RUNBOOK §6): loud, never silent loss. `moz-walg` uploads only the segment Postgres asks for, and each `wal-on` starts a new folder named after the database cluster, so a rebuilt cluster never collides with an earlier one's locked objects; a folder made for another cluster stops archiving, and a restore checks the restored cluster's id against its folder. What the lock doesn't stop: the token can still create new keys under `<env>/wal/` (planting future segment names would stall archiving, loudly; a forged base backup is ignored for recovery targets before the compromise, since the PITR check filters on R2's LastModified; so are files added to a genuine base backup after its stop sentinel; but for `latest`, or a target after the compromise, a copied or fully forged newer base backup can be restored and pass, so after a possible leak the target is always a time before it, RUNBOOK §6), and objects aged 30–35 days can still be deleted, so with weekly base backups the oldest point-in-time target the lock protects is about 23 days back. Monthly automated restore drill into a scratch database (ARCHITECTURE §9).

## 8. Files and uploads

- [x] Presigned PUT with exact content-type and max size; uploads land in a private `incoming/` prefix.
- [x] Server verifies magic bytes, re-encodes with sharp, strips metadata (EXIF/GPS), rejects animated/oversized/decompression-bomb images (pixel limit).
- [x] Public files served from a separate origin (`cdn.`) with `Content-Disposition` and correct `Content-Type`; no HTML/SVG uploads.
- [x] Banner text overlays rendered by us, not uploaded SVG.

## 9. Third parties and AI

- [x] All third-party API keys server-side only; least-privilege scopes (Google OAuth: `openid email profile`).
- [x] Review help (P3-02b): the draft is written on our server from the stars, the chosen chip labels and the user note (≤ 500 chars); nothing is sent to any outside service. Output ≤ 60 words (chip sentences dropped first; the note is never cut; "N out of 5" is dropped only when note + N would pass the note's 500 characters), plain text, filtered on the whole draft for markup, URLs, emails, phone numbers and control/bidi/zero-width characters. No branch on the rating except the number itself. Drafts are never logged by us, nor stored unless the customer sends the draft as private feedback (then it is kept as the note, 24 months). The server requires the 18+ flag. A paid model could be added later as one `ReviewAssistant` adapter, with its own review.
- [x] Review help is turned on only by the admin owner on `/admin/content` (audited; the environment can force it off, never on). Per-customer daily count in one Redis script (INCR, EXPIRE 48 h, London day), after the flag, membership and 18+ checks; Redis down → refused. The number is owner-only (RLS) and 1–20 (zod and a DB trigger); missing or invalid → 5.
- [x] Web Push payloads contain no personal data beyond the message text.
- [x] Analytics: no advertising trackers, IP anonymised, no session replay on authenticated pages.

## 10. Supply chain and CI

- [x] Lockfile committed; `pnpm install --frozen-lockfile` in CI.
- [x] Dependency audit (`pnpm audit --prod` + OSV-Scanner) — block on high/critical with a fix available.
- [x] Static analysis: Semgrep (OWASP + secrets rules) on every push. CodeQL only where it is licensed: GitHub code scanning on a private repo needs GitHub Code Security (paid add-on), so on Free/Pro CodeQL runs only if the repo is public or the client licenses it (DECISIONS).
- [x] Secret scanning: gitleaks pre-commit hook + CI.
- [ ] Renovate/Dependabot weekly, grouped minor/patch.
- [x] SBOM generated per release (CycloneDX).
- [x] Prefer well-maintained packages; justify each new runtime dependency in DECISIONS.md (one line).
- [x] Security-relevant dependencies are configured explicitly per §14; adding or upgrading one without its inventory fails review.

## 11. Infrastructure

One Hostinger VPS runs production and staging (ARCHITECTURE §9). The host is provisioned by an idempotent hardening script in `infra/`; a second run makes no changes.

- [x] **Origin lock is mandatory**: the origin is reachable only through Cloudflare Tunnel (`cloudflared`, one tunnel per environment). The host has no inbound 80/443; Caddy and the app publish no host ports. A check from outside to the VPS IP on 80/443 must fail. **Staging** (T-5; P5-12 step F, RUNBOOK §54) has its own Tunnel only: Caddy publishes no port and has no TLS site, and the host firewall is closed (`moz-origin-firewall close`: 80 and 443 drop everyone, Cloudflare too). `moz-deploy` refuses such a release while the firewall is open and checks after it that nothing listens on the host's 443. The closed mode is the host's, not the release's, so it stays through a rollback. Each staging deploy proves from outside that direct 443 and 80 time out (curl exit 28); that alone doesn't show 443 closed to Cloudflare, RUNBOOK §54 step 8 does. The origin certificate and Authenticated Origin Pulls of the time before the Tunnel are retired from the releases; the key files, the two GitHub secrets and the Cloudflare settings go with §54 step 10.2, and T-5 stays open until that is recorded.
- [x] Host firewall: ufw default-deny inbound; only SSH is open.
- [x] SSH key-only (password and root login disabled) as a non-root `deploy` user; both developers' keys installed; fail2ban on SSH.
- [x] unattended-upgrades for security updates (reboot window documented in the RUNBOOK; containers restart and the Tunnel reconnects).
- [x] Docker log rotation (size + count, 180 days of app logs) so logs never fill the disk; swap configured; disk alert at 80%.
- [x] Containers run as non-root, read-only filesystem where possible, with a memory limit each (`infra/RESOURCES.md`). Caddy's configuration and the maintenance page are in an image built on the host from the release's own files on the digest-pinned base, named after their hash and never pulled (`pull_policy: never`; P5-12, KI-293). It holds public files only: `caddy.env` stays root-only on the host.
- [x] **Staging isolation on the same host**: a separate Compose project with its own networks, volumes, Postgres, Redis, secrets, R2 bucket or prefix, Google OAuth client and tunnel; no network, volume or secret shared with production; CPU and memory limits so it can never starve production; basic auth + `noindex` on everything except the three status-only health URLs and the public files the browser or Google fetches without credentials (the two web app manifests, their icons and screenshots, `sw.js`, the offline page `/offline` and `/.well-known/assetlinks.json`; exact raw URIs, GET/HEAD, no credentials passed on; DECISIONS 13 Dec "fu-B-pwa-staging"). **Temporary exception for the client demo (T-23, DR-02, DECISIONS 17 Dec):** staging has no basic auth while it is the demo environment (`noindex` stays on every handle, credentials are still stripped before the app, `/dev/*` is a 404, admin owners need a passkey); P6-01 puts a login back with a new strong password.
- [x] Redis: on the internal Docker network only; password, TLS and a per-environment key prefix are required in staging and production (boot fails without them).
- [x] Postgres on the internal Docker network only, never published to a host port; reachable only by that environment's app, worker, Umami and backup jobs. Umami has its own database and role with no access to the app database.
- [x] Separate DB roles: owner/migrations, `moz_app` (web, no `BYPASSRLS`), `moz_auth` (identity layer, no `BYPASSRLS`), `moz_worker` (cross-shop sweeps; its URL only in the worker/CLI containers). From the next `harden.sh` and the Deploy after it, the worker container doesn't hold the `moz_auth` URL (`worker-daemon.env`); only the web process and the one-off synthetic checks do. Enforced at boot: the app refuses to start if connected as the owner role or a superuser, or if `moz_app` has `BYPASSRLS`. The owner connection string is used only by the deploy job's migration step (ARCHITECTURE §9).
- [x] TLS terminates at Cloudflare (Always Use HTTPS, HSTS); `cloudflared` → Caddy over the internal network. Caddy trusts no proxy headers: `X-Forwarded-Host` is always the host it matched (Next's Server Action origin check reads it before `Host`), and the visitor's IP is `CF-Connecting-IP`. `cloudflared` logs at `fatal` only, because at error level it writes a failed request's whole URL. (Staging's own Tunnel: see "Origin lock".)
- [x] Backup bucket: its own R2 token scoped to that bucket only (separate from the uploads token); the host holds only the public encryption key. From the next `harden.sh` and the Deploy after it, the R2 endpoint is pinned on the host (`/etc/moz/<env>/backup-endpoint`): `write-env` refuses another endpoint; a developer changes the pin with `moz-deploy pin-backup` (RUNBOOK §6).
- [x] Cloudflare free WAF managed rules, Bot Fight Mode and the free rate-limit rule on, as a backstop; our Redis limits are the real control (§6).

## 12. Logging, audit and incidents

- [x] Audit log entries for: sign-ins (staff/admin, success and failure), role changes, approvals/rejections, reversals, redemptions, offer publish, announcements, moderation actions, plan/payment changes, data exports, view-as-shop, admin reads of customer PII (`AdminScope`), cross-shop system sweeps.
- [x] Audit rows are written in the same transaction as the action they record.
- [ ] Audit log is exported at least hourly to write-once storage where available (an R2 bucket lock rule on the free plan if offered); otherwise as an hourly signed export to the backup bucket. Each row carries a hash chain (hash of the previous row + its own content); a verification job detects gaps or edits. Admins can export a date range as CSV (formula-injection safe).
- [x] Alerts: error-rate spike, failed-login spike, account lockouts, fraud flags, queue backlog, outbox age > 2 min, backup failure (no dump in 26 h, WAL lag > 10 min), disk > 80%, provider quota at 70%. All alerts go to both developers (health-job email, Sentry alert forwarding, UptimeRobot push). Response is best-effort business hours; there is no 24/7 rota.
- [x] `docs/RUNBOOK.md` is created in P0-13 and extended every phase: deploy, rollback, restore, Redis loss, key leak and rotation, email provider outage, and the incident process (triage, contain, rotate secrets, notify client, ICO notification within 72 hours where required).

## 13. Pre-launch checklist

- [ ] All boxes above ticked or explicitly deferred with a DECISIONS.md entry.
- [x] Authz matrix 100% passing.
- [x] OWASP ZAP authenticated scan (plus the weekly baseline) against staging: no High/Medium unresolved.
- [x] Semgrep/OSV (and CodeQL where licensed, §10): no unresolved High/Critical.
- [ ] Secrets rotated from staging values; production keys unique.
- [ ] Security headers verified (securityheaders.com grade A or better).
- [x] Full rebuild-and-restore rehearsal done once before launch (fresh VPS from `infra/` scripts, locally or on a temporary hourly-billed VPS; restore; outbox replay; integrity + reconciliation) within RTO ≤ 2 h and RPO ≤ 5 min; the monthly automated restore drill into a scratch database is passing (ARCHITECTURE §9). _Deferred to P5-12 criterion 1, still to do: the run with the real dump and key; the tooling was rehearsed on generated data on 23 Dec 2026._
- [x] Security assurance for launch: the authenticated ZAP scan, this checklist and our security-reviewer runs. An independent penetration test is **optional and client-funded** (H-24); it is not promised. If the client commissions one, its High/Medium findings are fixed or accepted in DECISIONS before launch. Recommend Cyber Essentials to the client.
- [x] `/.well-known/security.txt` published with a contact and a vulnerability disclosure policy (VDP) page.
- [x] SECURITY conformance test (§14) passes against the production build.

## 14. Library security configuration

Applies to every security-relevant dependency: auth, sessions, cookies, CSP, rate limiting, uploads, crypto, HTTP clients.

- [x] The task that adds or upgrades such a dependency inventories its options, endpoints and `NODE_ENV`/production-only branches, and records the inventory in DECISIONS.
- [x] Every value this file specifies is set explicitly in config. Relying on a library default for a value SECURITY.md specifies is a forbidden shortcut.
- [x] Better Auth route allowlist test: every route under `/api/auth/*` is on a reviewed list; an unreviewed route fails CI.
- [x] Unused Better Auth endpoints are disabled (`disabledPaths`).
- [x] Blanket per-IP Redis limit on all `/api/auth/*` (§6), in addition to per-route limits.
- [x] SECURITY conformance test, run against the production build in CI: cookie names, flags and Max-Age per role; session limits per role; client IP under spoofed forwarding headers; security headers; rate limits.

## 15. Large-organisation controls

Only the free controls are kept (H-24 answered); build in P5.

- [x] Passkeys mandatory for super admins.
- [ ] Sealed break-glass admin account (credentials in the password manager only); any use raises an alert and is audit-logged.
- [ ] Audit export per §12 (hash chain, hourly export, admin CSV export).
