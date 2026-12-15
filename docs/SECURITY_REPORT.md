# Security report: SECURITY.md item by item (P5-07)

One row per checkbox of `docs/SECURITY.md` §2–§15, in order (ids are section.position). **Status:** `evidence` (the test file, test title or command that proves it; the box is ticked), `deferred` (a `DECISIONS "<heading>"` and the target task; the box is ticked with the deferral), or `open` (the P5-07 step that closes it). `scripts/security-report.test.ts` keeps this file and SECURITY.md in step: same items in the same order, every cited file exists, every deferral names a real DECISIONS heading, and a box is ticked exactly when its row is not `open`. P5-07 step H leaves no row `open` (criterion 1).

## 2. Authentication

| Id | Item | Status | Evidence |
|---|---|---|---|
| 2.1 | Customers: Google OAuth (state + PKCE) and email magic links (single-use, 15 min, bound… | open | step H (map to tests) |
| 2.2 | Magic link opens a confirm page; the token is consumed only on POST from that page (mai… | open | step H (map to tests) |
| 2.3 | Staff and admins: email + password (Argon2id, min 12 chars, breached-password check via… | open | step H (map to tests) |
| 2.4 | Staff 2FA enrolment is tied to a single-use invite (built before P2 staff invites) | open | step H (map to tests) |
| 2.5 | Admin sign-in requires 2FA every session; optional IP allowlist via env. | open | step H (map to tests) |
| 2.6 | No account enumeration: identical responses/timing for known and unknown emails. | open | step H (map to tests) |
| 2.7 | Login throttling per account and per IP (exponential backoff after 5 failures); lockout… | open | step H (map to tests) |
| 2.8 | Lockout cannot be used for denial of service: when an account is locked, the next attem… | open | step H (map to tests) |
| 2.9 | Second-factor failures (TOTP, recovery code, passkey) are counted per user and throttle… | open | step H (map to tests) |
| 2.10 | Re-authentication (2FA) for sensitive actions: changing staff roles, exporting customer… | open | step H (map to tests) |
| 2.11 | Sign-out all devices; session list in Me and in dashboard. | open | step H (map to tests) |
| 2.12 | Session lifetimes: staff sessions have an absolute limit of 12 h from sign-in, admin se… | open | step H (map to tests) |
| 2.13 | Staff and admin sign-ins (success and failure) are audit-logged (§12). | open | step H (map to tests) |

## 3. Authorisation

| Id | Item | Status | Evidence |
|---|---|---|---|
| 3.1 | Central policy functions in src/server/authz: requireCustomer(), requireShopRole(shopId… | open | step H (map to tests) |
| 3.2 | Repositories require a scope parameter; no findById(id) without shopId/userId. | open | step H (map to tests) |
| 3.3 | Deny by default; explicit allow per action. Staff per-award limit enforced server-side. | open | step H (map to tests) |
| 3.4 | Authorisation test matrix (tests/authz/): for every action/route, assert anonymous, cus… | open | step H (map to tests) |
| 3.5 | Public IDs are unguessable (UUIDv7 internally, random codes publicly); never rely on ob… | open | step H (map to tests) |
| 3.6 | "View as shop" for admins is read-only, time-limited, bannered and audit-logged. | open | step H (map to tests) |
| 3.7 | Row-Level Security is mandatory (built in P0, before any P1 table): policies on every s… | evidence | [P0-20] catalog test in `tests/integration/rls.test.ts`; the scoped-transaction helper's settings tests (same file, "edge cases: settings are transaction-local") |
| 3.8 | RLS is forced: every scoped table has ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SEC… | evidence | `tests/integration/rls.test.ts` (catalog; "FORCE: the table owner (not a superuser) is filtered too"); `pnpm db:release-check` steps 7–10 (the owner sweep as the real moz_owner after a second release: no inheriting membership, 0 rows in every RLS table it owns, NOLOGIN owners for tables handed to definer roles; the inheritance window probe; a granted-back inheriting membership fails the sweep); `src/server/db/migrate-owner.test.ts`; `scripts/release-db-check.test.ts` "bootstrap.sql's INHERIT FALSE step is its last membership step". At rest the owner keeps SET + ADMIN on the definer roles (LOW, accepted: the owner URL exists only in the migrate container, §11) |
| 3.9 | The migration checker fails a scoped table without RLS, without FORCE ROW LEVEL SECURIT… | evidence | `scripts/check-migrations.test.ts` (negative fixtures: no RLS, no FORCE, no policy) |
| 3.10 | The web app refuses to boot when connected as the owner role or a superuser (§11). | evidence | `tests/integration/boot-db-role.test.ts` (owner, superuser, member of the owner, BYPASSRLS refused) |
| 3.11 | The web DB role moz_app has no BYPASSRLS | evidence | `tests/integration/boot-db-role.test.ts`; `tests/integration/rls.test.ts` ("AC2a and AC4: raw SQL as each role", "AC4: cross-shop sweeps run as moz_worker and are audit-logged") |
| 3.12 | Cross-shop admin reads use AdminScope and write an audit row per read. | open | step H (map to tests) |
| 3.13 | The authz matrix includes a "bypass the app filter" test per shop-scoped table: a query… | evidence | `tests/integration/rls.test.ts` ("AC1: with the app filter removed, RLS alone blocks cross-shop reads" and "… writes"); the authz matrix in `tests/authz/` |

## 4. Input, output and injection

| Id | Item | Status | Evidence |
|---|---|---|---|
| 4.1 | Zod validation on every input (body, params, query, headers used); strict schemas (.str… | open | step H (map to tests) |
| 4.2 | Drizzle query builder / parameterised SQL only; no string-concatenated SQL. | open | step H (map to tests) |
| 4.3 | React escaping; no dangerouslySetInnerHTML except sanitized, admin-authored rich text (… | open | step H (map to tests) |
| 4.4 | Redirect/return URLs validated against an allowlist of internal paths. | open | step H (map to tests) |
| 4.5 | No server-side fetching of user-supplied URLs (Google Business link is stored and displ… | open | step H (map to tests) |
| 4.6 | Email templates escape all user data; no user data in email headers. | open | step H (map to tests) |
| 4.7 | CSV exports protected against formula injection (prefix ' for cells starting with = + -… | open | step H (map to tests) |

## 5. Sessions, CSRF and headers

| Id | Item | Status | Evidence |
|---|---|---|---|
| 5.1 | Session cookies: __Host- prefix, Secure, HttpOnly, SameSite=Lax, rotated on sign-in and… | open | step H (map to tests) |
| 5.2 | CSRF: Server Actions' built-in origin check + SameSite; Route Handlers that mutate veri… | open | step H (map to tests) |
| 5.3 | Middleware is proxy.ts (Next 16) | open | step H (map to tests) |
| 5.4 | Incoming x-request-id is validated: kept only when set by the trusted proxy and well-fo… | evidence | `src/proxy.test.ts` (client-chosen and malformed ids replaced); `src/lib/request-id.test.ts` and `src/server/actionTemplate.test.ts` (routes and actions that skip the proxy, P5-07) |
| 5.5 | Prefetch requests (RSC/router prefetch) still receive the static security headers (HSTS… | open | step H (map to tests) |
| 5.6 | CSP and caching: HTML is never cached at the CDN or any shared cache, so a nonce is nev… | open | step H (map to tests) |
| 5.7 | Security headers (set in proxy.ts / config): strict CSP with per-request nonces (defaul… | open | step H (map to tests) |
| 5.8 | /dev/* routes return 404 in production. | open | step H (map to tests) |

## 6. Abuse and rate limits

| Id | Item | Status | Evidence |
|---|---|---|---|
| 6.1 | Limiter fail modes when Redis is unreachable: auth and money endpoints (sign-in, magic… | evidence | `tests/integration/fail-modes.test.ts` ("[P0-18] Redis down: limiter fail modes": fail-closed action 503 + retry, route handler 503 with Retry-After, fail-open public GET answers); `tests/integration/limiter-connection.test.ts` (P4-10 750 ms deadline; P5-07 "every limiter caller: stalled loop → normal answer; Redis error → fail closed" for step-up, review help, download guard; `socketTimeout` 5 s set explicitly) |
| 6.2 | Client IP comes only from TRUSTED_PROXY handling | open | step H (map to tests) |
| 6.3 | Redemption and claim codes (6 chars Crockford base32, ~30 bits, crypto-random) are sing… | open | step H (map to tests) |
| 6.4 | Turnstile on registration, magic-link request, reveal number (after 5/day), report form… | open | step H (map to tests) |
| 6.5 | Fraud rules (PRODUCT.md §16) run as jobs after awards, game scores, referrals and far-f… | open | step H (map to tests) |
| 6.6 | Game scores validated server-side (min duration per score, max score rate); rewards cap… | open | step H (map to tests) |
| 6.7 | Member QR encodes a short-lived token, encrypted and MAC'd (AES-256-CTR + HMAC-SHA256,… | open | step H (map to tests) |

## 7. Data protection

| Id | Item | Status | Evidence |
|---|---|---|---|
| 7.1 | TLS 1.2+ everywhere; HSTS preload. | open | step H (map to tests) |
| 7.2 | Encryption at rest: R2 encrypts by default; backups are encrypted by us before upload (… | open | step H (map to tests) |
| 7.3 | Keys are separate per purpose: Better Auth secret; field-encryption data key (with key… | evidence | `src/server/env.test.ts` ("boot fails when two secrets are equal"; P5-07: provider secrets too, staging/production); `src/server/security/keys.test.ts` (HKDF subkeys per purpose) |
| 7.4 | Secrets handling | open | step H (map to tests) |
| 7.5 | Secret inventory (P0-19, B4) | open | step H (map to tests) |
| 7.6 | Claude never sees a staging or production secret | open | step H (map to tests) |
| 7.7 | Rotation runbook for every key (in docs/RUNBOOK.md) and a tested re-encryption job that… | open | RUNBOOK rotation sections exist; the re-encryption timing on a 50,000-member staging copy is step G (H-104, criterion 4) |
| 7.8 | Data minimisation: birthday stored as day+month only; no precise location stored; listi… | open | step H (map to tests) |
| 7.9 | The ledger holds no PII: subject is the membership ID only; no names, emails, phones or… | open | step H (map to tests) |
| 7.10 | Share cards, exports and logs never contain phone, email, member ID or tokens. | open | step H (map to tests) |
| 7.11 | Data export (JSON/CSV) and deletion workflows (PRODUCT.md §17); deletion anonymises the… | open | step H (map to tests) |
| 7.12 | Retention follows the schedule in COMPLIANCE §2 (each data type has a removal job and a… | open | step H (map to tests) |
| 7.13 | Backups (nightly dumps, WAL and base backups) are encrypted on the host before upload w… | open | step H (map to tests) |

## 8. Files and uploads

| Id | Item | Status | Evidence |
|---|---|---|---|
| 8.1 | Presigned PUT with exact content-type and max size; uploads land in a private incoming/… | open | step H (map to tests) |
| 8.2 | Server verifies magic bytes, re-encodes with sharp, strips metadata (EXIF/GPS), rejects… | open | step H (map to tests) |
| 8.3 | Public files served from a separate origin (cdn.) with Content-Disposition and correct… | open | step H (map to tests) |
| 8.4 | Banner text overlays rendered by us, not uploaded SVG. | open | step H (map to tests) |

## 9. Third parties and AI

| Id | Item | Status | Evidence |
|---|---|---|---|
| 9.1 | All third-party API keys server-side only; least-privilege scopes (Google OAuth: openid… | open | step H (map to tests) |
| 9.2 | Review help (P3-02b): the draft is written on our server from the stars, the chosen chi… | open | step H (map to tests) |
| 9.3 | Review help is turned on only by the admin owner on /admin/content (audited; the enviro… | open | step H (map to tests) |
| 9.4 | Web Push payloads contain no personal data beyond the message text. | open | step H (map to tests) |
| 9.5 | Analytics: no advertising trackers, IP anonymised, no session replay on authenticated p… | open | step H (map to tests) |

## 10. Supply chain and CI

| Id | Item | Status | Evidence |
|---|---|---|---|
| 10.1 | Lockfile committed; pnpm install --frozen-lockfile in CI. | open | step H (map to tests) |
| 10.2 | Dependency audit (pnpm audit --prod + OSV-Scanner) — block on high/critical with a fix… | evidence | CI `dependency scan` job in `.github/workflows/ci.yml` (OSV-Scanner v2.7.0 by checksum → `pnpm osv:gate`, `pnpm audit --prod --audit-level high`); `scripts/osv-gate.test.ts`. G1 run 15 Dec (pinned OSV image, output in git-ignored .artifacts/security/): 0 high/critical with a fix, 8 moderate/low below the line (DECISIONS "P5-07 step G1") |
| 10.3 | Static analysis: Semgrep (OWASP + secrets rules) on every push | evidence | `scripts/sast.ts` + `scripts/sast.test.ts` (Semgrep default + OWASP Top 10 + secrets, same command in CI and `gate:task`); G1 run 15 Dec: 3,181 files, 0 findings. The repo is public, so CodeQL runs: `.github/workflows/codeql.yml` (push to main + weekly), `scripts/scheduled-workflow.test.ts` "CodeQL and workflow hygiene"; its first run is on main at landing (step H, criterion 1) |
| 10.4 | Secret scanning: gitleaks pre-commit hook + CI. | open | step H (map to tests) |
| 10.5 | Renovate/Dependabot weekly, grouped minor/patch. | open | step H (map to tests) |
| 10.6 | SBOM generated per release (CycloneDX). | open | built: `scripts/sbom.sh` (checksum-pinned Trivy CycloneDX; refuses vulnerability findings), the SBOM step in `.github/workflows/deploy.yml`, `scripts/scheduled-workflow.test.ts` "each production release generates a CycloneDX SBOM"; open until a real SBOM exists (the first production deploy's run artifact, or a local `pnpm sbom:image` once Docker has the memory: the G1 local build ran out of it, KI-263) |
| 10.7 | Prefer well-maintained packages; justify each new runtime dependency in DECISIONS.md (o… | open | step H (map to tests) |
| 10.8 | Security-relevant dependencies are configured explicitly per §14; adding or upgrading o… | open | step H (map to tests) |

## 11. Infrastructure

| Id | Item | Status | Evidence |
|---|---|---|---|
| 11.1 | Origin lock is mandatory: the origin is reachable only through Cloudflare Tunnel (cloud… | open | step H (map to tests) |
| 11.2 | Host firewall: ufw default-deny inbound; only SSH is open. | open | step H (map to tests) |
| 11.3 | SSH key-only (password and root login disabled) as a non-root deploy user; both develop… | open | step H (map to tests) |
| 11.4 | unattended-upgrades for security updates (reboot window documented in the RUNBOOK; cont… | open | step H (map to tests) |
| 11.5 | Docker log rotation (size + count, 30 days of app logs) so logs never fill the disk; sw… | open | step H (map to tests) |
| 11.6 | Containers run as non-root, read-only filesystem where possible, with a memory limit ea… | open | step H (map to tests) |
| 11.7 | Staging isolation on the same host: a separate Compose project with its own networks, v… | open | step H (map to tests) |
| 11.8 | Redis: on the internal Docker network only; password, TLS and a per-environment key pre… | open | step H (map to tests) |
| 11.9 | Postgres on the internal Docker network only, never published to a host port; reachable… | open | step H (map to tests) |
| 11.10 | Separate DB roles: owner/migrations, moz_app (web, no BYPASSRLS), moz_auth (identity la… | open | step H (map to tests) |
| 11.11 | TLS terminates at Cloudflare (Always Use HTTPS, HSTS); cloudflared → Caddy over the int… | open | step H (map to tests) |
| 11.12 | Backup bucket: its own R2 token scoped to that bucket only (separate from the uploads t… | open | step H (map to tests) |
| 11.13 | Cloudflare free WAF managed rules, Bot Fight Mode and the free rate-limit rule on, as a… | open | step H (map to tests) |

## 12. Logging, audit and incidents

| Id | Item | Status | Evidence |
|---|---|---|---|
| 12.1 | Audit log entries for: sign-ins (staff/admin, success and failure), role changes, appro… | open | step H (map to tests) |
| 12.2 | Audit rows are written in the same transaction as the action they record. | open | step H (map to tests) |
| 12.3 | Audit log is exported at least hourly to write-once storage where available (an R2 buck… | open | built and tested on MinIO with object lock (see 15.3, `tests/integration/audit-export.test.ts`); open until the staging R2 bucket lock rule and token scope are checked (H-103, step G: the token cannot delete, overwrite or change the lock, MED-7) |
| 12.4 | Alerts: error-rate spike, failed-login spike, account lockouts, fraud flags, queue back… | open | step H (map to tests) |
| 12.5 | docs/RUNBOOK.md is created in P0-13 and extended every phase: deploy, rollback, restore… | open | step H (map to tests) |

## 13. Pre-launch checklist

| Id | Item | Status | Evidence |
|---|---|---|---|
| 13.1 | All boxes above ticked or explicitly deferred with a DECISIONS.md entry. | open | steps G–H |
| 13.2 | Authz matrix 100% passing. | open | steps G–H |
| 13.3 | OWASP ZAP authenticated scan (plus the weekly baseline) against staging: no High/Medium… | open | step G: signed-in ZAP on staging (HIGH-4 rules, reports only in .artifacts/) needs a staging deploy; weekly baseline: dispatched run 49601297815 from wip/P5-07 (15 Dec, success: FAIL 0, WARN 9 kinds, PASS 58; one Medium, CSP `style-src 'unsafe-inline'`, awaits the human's accept-or-fix decision; the rest Low/informational, FOLLOWUPS); first Monday run 21 Dec (step H) |
| 13.4 | Semgrep/OSV (and CodeQL where licensed, §10): no unresolved High/Critical. | open | G1 15 Dec: Semgrep 0 findings, OSV 0 high/critical (see 10.2, 10.3); CodeQL's first run on main at landing (step H) |
| 13.5 | Secrets rotated from staging values; production keys unique. | open | step G: production secrets via deploy-secrets.mjs production (H-105) |
| 13.6 | Security headers verified (securityheaders.com grade A or better). | open | step G: securityheaders.com on a staging URL past basic auth after a staging deploy (criterion 5); `tests/e2e/security-conformance.spec.ts` stays the CI proof |
| 13.7 | Full rebuild-and-restore rehearsal done once before launch (fresh VPS from infra/ scrip… | open | steps G–H |
| 13.8 | Security assurance for launch: the authenticated ZAP scan, this checklist and our secur… | open | steps G–H |
| 13.9 | /.well-known/security.txt published with a contact and a vulnerability disclosure polic… | evidence | `src/app/.well-known/security.txt/route.test.ts` (fields, text/plain, 404 outside production), `src/lib/security-txt.test.ts` (fixed Expires ≤ 365 d, fails 60 days before it lapses), `tests/e2e/vulnerability-disclosure.spec.ts` (VDP page at 320/1440); served on production only, so it is live from launch (P5-12) |
| 13.10 | SECURITY conformance test (§14) passes against the production build. | open | steps G–H |

## 14. Library security configuration

| Id | Item | Status | Evidence |
|---|---|---|---|
| 14.1 | The task that adds or upgrades such a dependency inventories its options, endpoints and… | open | step H (map to tests) |
| 14.2 | Every value this file specifies is set explicitly in config | open | step H (map to tests) |
| 14.3 | Better Auth route allowlist test: every route under /api/auth/* is on a reviewed list;… | open | step H (map to tests) |
| 14.4 | Unused Better Auth endpoints are disabled (disabledPaths). | open | step H (map to tests) |
| 14.5 | Blanket per-IP Redis limit on all /api/auth/* (§6), in addition to per-route limits. | open | step H (map to tests) |
| 14.6 | SECURITY conformance test, run against the production build in CI: cookie names, flags… | open | step H (map to tests) |

## 15. Large-organisation controls

| Id | Item | Status | Evidence |
|---|---|---|---|
| 15.1 | Passkeys mandatory for super admins. | evidence | Admin owner rule (decision 8: "super admin" = the admin `owner` role): `src/server/authz/policies.test.ts` "an admin owner needs a passkey"; `tests/e2e/passkeys.spec.ts` (owner without a passkey reaches only enrolment; C-16; C-118); `tests/integration/passkey-step-up.test.ts` (MED-8 verifier, HIGH-3 add/remove step-up, last owner passkey refused); `tests/authz/passkeys.authz.test.ts` |
| 15.2 | Sealed break-glass admin account (credentials in the password manager only); any use ra… | open | built: `tests/integration/break-glass.test.ts` (CLI create/remove, MED-9 alert via outbox in the audit transaction, failed-attempt alerts), `tests/e2e/break-glass.spec.ts` (30-min session, banner, sealed team row), `scripts/break-glass.test.ts`; ticked in step H once the staging account exists with its credentials in the password manager only (H-105) |
| 15.3 | Audit export per §12 (hash chain, hourly export, admin CSV export). | open | Built and tested: hash chain + hourly export + verify `tests/integration/audit-export.test.ts` (whole hours once, open-transaction bound HIGH-1, lock MED-6, 412 replay, append-only batches, verify against bucket manifests HIGH-2, C-300 drop guard), `src/lib/audit-chain.test.ts`; admin CSV `tests/integration/audit-log-viewer.test.ts` "[P2-15] audit CSV export" (formula-safe). Deploy wiring (H review MED 2): the bucket and its key pair reach the worker only, required once the bucket is set (`scripts/deploy-env.test.ts` "[P5-07] the audit bucket and its key pair go to the worker only"), the web process refuses the key pair (`src/server/boot.test.ts` "[P5-07] only the worker holds the audit bucket's key pair"). Open until H-103 (step G): the staging bucket exists, `AUDIT_S3_*_STAGING` are set, `AUDIT_S3_BUCKET` is uncommented in `infra/deploy/staging.env` and a staging hour is exported (with item 12.3's token check) |
