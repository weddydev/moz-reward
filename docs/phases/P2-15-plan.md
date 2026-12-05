# P2-15 plan: admin team, audit log, overview, System page (+ award cap)

_Written 4 Dec 2026 (step A, lane B). Brief: `docs/phases/P2.md` P2-15 (tightened in the same commit: measurable
criteria, edge cases, tests, verify per page). Carried in: C-97 (award cap, CARRIED_LATER), C-123 (admin invites get
the C-07 invite-bound TOTP enrolment, PROGRESS). No FOLLOWUPS line is tagged P2-15. DECISIONS lines that name P2-15:
invoice settings stay owner-only (nothing on the Team page touches them); finance does not get a re-send button here
(no change). Security-relevant (CLAUDE.md §4): `security-reviewer` design check on this plan before step B._

_Revised 4 Dec 2026 (step A2) after the `security-reviewer` design check on 5d21bb7: every HIGH, MEDIUM and LOW
finding is taken. Tags in brackets (`[H1]`, `[M3]`, `[L2]`…) mark where each one lands; §14 maps every finding to
its test and the step (B–F) that delivers it. DECISIONS "P2-15 plan revised after the security design check"._

## 1. Who may do what (deny by default; authz matrix rows for every action and route)
Step-up = TOTP, 5 min, single use, bound to session + **its own purpose** + target `[M3]`; purposes added to
`STEP_UP_PURPOSES` (`src/server/auth/step-up.ts`).
| Page / action | Who | Step-up purpose · target |
|---|---|---|
| `/admin` Overview (each section filtered by role in the definer/server, §6) | every admin role | – |
| `/admin/team` read (members, 2FA status, open invites) | admin owner | – |
| Invite an admin (email, role incl. owner) | admin owner | `admin-invite` · `invite:<email key>:<role>` `[M3]` |
| Re-send an open invite (new token, expiry restarts: 72 h join) | admin owner | `admin-invite` · `resend:<invite id>` `[M3]` |
| Revoke an open invite | admin owner | – (removes access) |
| Change an admin's role | admin owner | `admin-role` · `role:<user id>:<new role>` `[M3]` |
| Remove an admin (deactivate) | admin owner | `admin-remove` · `remove:<user id>` `[M3]` |
| Reset an admin's second factor (not their own) | admin owner | `admin-2fa-reset` · `2fa-reset:<user id>` `[M3]` |
| `/admin/audit` viewer (full rows incl. meta; RLS owner-only `[M1]`) | admin owner | – |
| Audit CSV export (`POST /api/admin/audit/export`, same-origin only `[L5]`) | admin owner | `audit-export` · `export:<SHA-256 of the canonical filter string>` `[M2]` |
| `/admin/system` read | admin owner (route already owner-only, P0-13) | – |
| Failed job: retry, discard | admin owner | – |
| Run reconciliation now (`integrity.run`, exists) | admin owner | – |
| Award cap edit (`/admin/content`, C-97) | admin owner; moderator sees the value read-only | `award-cap` · `award-cap:<pence>:<gold>` `[L1]` |
| Accept an admin invite (`/staff/invite`, the shared invite page) | the invited address's own account, after the invite-bound enrolment, from an allowed IP (C-24) `[L4]` | – |
Support, moderator, finance: FORBIDDEN on everything above except Overview (and the read-only cap for moderator).
Support keeps the last-20 customer history on `/admin/customers/[id]` through a narrow definer (§3) `[M1]`.
Customers, shop staff/owners, anonymous and view-as sessions: FORBIDDEN on all of it. `*_by` columns always come from
`app.user_id`, never from input. Every new definer: NOLOGIN owner role, `SECURITY DEFINER`, `SET search_path =
pg_catalog, public, pg_temp`, `REVOKE ALL … FROM PUBLIC`, EXECUTE granted by name, explicit RLS policy `TO` its role
on each table it touches (tables keep FORCE RLS) `[H2]`.

## 2. Team (step B)
**Data (migration 0084, renumbered by `pnpm parallel:migrations` after P3-01 and P3-02):**
- `admin_invites` (id, email lower-cased + CHECK as `staff_invites`, role `admin_role`, kind `join | reenrol`,
  target_user_id (reenrol only, CHECK), token_hash (SHA-256 of 32 random bytes, CHECK shape), expires_at
  (`join` now() + 72 h, `reenrol` now() + 24 h `[M8]`), invited_by, send_count, enrolled_user_id,
  enrolled_session_id, enrolled_at, credential_user_id, accepted_at, accepted_by, revoked_at, revoked_by, swept_at,
  timestamps). Partial unique index: one open invite per email.
  RLS + FORCE; moz_app SELECT/INSERT/UPDATE only for `app_admin_role() = 'owner'`; guard trigger copied from
  `staff_invites_guard` (insert sets no server columns, `invited_by = app_user_id()`, exact 72 h; update = re-send
  or revoke only; a closed invite never changes). **Guard additions `[M4]`:** a moz_app INSERT with
  `kind = 'reenrol'` or a non-null `target_user_id` is refused (re-enrolment invites come only from
  `admin_reset_second_factor`); any `join` INSERT whose email belongs to an account with an active `admin_members`
  row is refused (check_violation, mapped to "already on the team"). No DELETE for moz_app.
- `admin_members` lockdown: revoke INSERT and DELETE from moz_app (rows come only from `admin_invite_accept`);
  UPDATE only of `role`, `active` by the owner, through a guard: no re-activation by UPDATE (a removed admin comes
  back by a new invite), no change of `user_id`/`invited_by`/`created_at`. The 0006 trigger already revokes the
  target's sessions on any role/active change. `[L7]` Confirmed unaffected: the demo seed writes `admin_members` as
  moz_worker (`dbAs("system")`, `src/server/db/seed.ts:95` → `demo-seed.ts:484`, `onConflictDoNothing`, never an
  UPDATE) and `makeAdmin` (`src/server/testing/factories.ts:232`) as the owner connection (`testOwnerDb`); neither
  runs as moz_app. `pnpm db:seed` twice + `db:release-check` stay green (gate).
- **Last-owner protection `[H1]`:** `admin_members_keep_an_owner` (AFTER UPDATE OF role, active, user_id OR DELETE),
  a copy of `shop_staff_keep_an_owner` (0042:204-226): returns early unless OLD was an active owner and NEW isn't
  (cascade check as `shop_staff_cascading`); **the trigger itself** takes
  `pg_advisory_xact_lock(hashtextextended('admin_owners', 0))`, then `admin_lock_other_owners(OLD.user_id)` (definer
  copied from `shop_lock_other_owners`: counts the other active owners `FOR UPDATE`); `< 1` → `check_violation`,
  constraint `admin_members_last_owner`. No service-side lock is relied on. The service maps the constraint to "There
  must always be an admin owner" and SQLSTATE 40001 (REPEATABLE READ / SERIALIZABLE callers) to "The team changed
  while you were saving. Try again."
- NOLOGIN definer role `moz_admin_team` (column grants only) owns: `admin_team()` (owner only: user id, name, email,
  role, active, TOTP on/off, passkey count, added, invited-by name; open invites with their address, role, sent
  count and expiry), `admin_invite_preview / _mark_credential / _mark_enrolled / _accept` (EXECUTE for moz_auth only,
  the exact checks of the 0042 staff definers), `admin_team_has_email(p_email)` (owner only, boolean: already an
  admin, or an open invite).
- **`admin_reset_second_factor(p_user)` `[H2]`** has its own NOLOGIN owner role `moz_admin_2fa_reset` (not
  `moz_admin_team`, whose definers moz_auth executes); EXECUTE for moz_app only. Refuses unless the caller is an
  active owner and `p_user <> app_user_id()`; locks the target's `admin_members` row `FOR UPDATE` and refuses
  (`not_admin`) unless it exists and is active. Then, one transaction: revokes the target's earlier open `reenrol`
  invites; deletes `two_factors`, `passkeys`, the target's trust-device `verifications` rows (the 2FA plugin's trust-device identifiers, if any) `[M9]` and `sessions`; sets
  `users.two_factor_enabled = false`; inserts the new `reenrol` invite (24 h); writes the audit row. Explicit RLS
  policies `TO moz_admin_2fa_reset` on `admin_members`, `admin_invites`, `two_factors`, `passkeys`,
  `verifications`, `sessions`, `users` (column UPDATE `two_factor_enabled` only); REVOKE ALL FROM PUBLIC; pinned
  search_path.
- `admin_invite_accept` refuses: unknown / revoked / expired / accepted (each its own status); the account's email ≠
  invite email; a blocked, erased or erasure-pending account; an account with an active `shop_staff` row
  (`wrong_account`, mirrors `staff_invite_accept` refusing admins; Defaults); no verified TOTP (`no_totp`); a session
  that is neither MFA-verified nor the session the invite-bound enrolment created within 1 h (`needs_sign_in`); a
  request IP outside the admin allowlist when one is configured (C-24; `ip_not_allowed`, checked in the action with
  the existing `admin-allowlist` before the definer runs) `[L4]`.
  `join`: inserts the `admin_members` row (or re-activates a removed one with the invite's role); `reenrol`: only for
  `target_user_id`, row must exist and be active, nothing else changes. **Per-user lock `[L3]`:** both
  `admin_invite_accept` and `staff_invite_accept` (CREATE OR REPLACE in this migration) take
  `pg_advisory_xact_lock(hashtextextended('invite_accept:' || user_id, 0))` first, so a concurrent staff and admin
  accept for one account can't both pass the "never both" check.
**C-123 (C-07 binding for admins):** `inviteAllowsEnrolment` / `recordInviteEnrolment` (src/server/auth/
invite-enrolment.ts) look the held token up in `staff_invites` then `admin_invites` (same token shape, unique
random tokens). `inviteAllowsEnrolment` allows invite-bound enrolment **only when the account has no verified
factor** (no verified `two_factors` row, no passkey) `[M4]`; nothing else lets an account enrol a second factor: an
admin without TOTP (new, or after a reset) can enrol only from an open admin invite naming their address. The
invite page `/staff/invite` serves both kinds ("Join the Moz Rewards admin team as Support"); the password step
(`startInviteAccount`) and C-25 credential trigger are reused unchanged. **`readInvitePage` by kind `[L4]`**
(`src/server/auth/staff-invite.ts:113` closes the page for any admin today): a staff invite stays closed for an
admin; an admin `join` invite opens for an account that is not an active admin (a removed admin re-joining works);
a `reenrol` invite opens only for its `target_user_id` (an active admin).
**Credential sweep `[M5]`:** `sweepInviteCredential` (`src/server/repos/staff.ts:553-557` counts only
`staff_invites` today) and the admin sweep share one "still needed" check: open invites for the address in
**both** `staff_invites` and `admin_invites`, plus any `shop_staff` or `admin_members` row; both lock the user's rows
in both invite tables `FOR UPDATE` first. Removing a credential left by an admin invite writes
`admin.invite_credential_swept` `[L6]`.
**Services / actions** (`src/server/services/admin-team.ts`, `src/features/admin/team/actions.ts`): invite (zod
email ≤ 254, role enum; "already on the team" / "an invite is already open" friendly messages from
`admin_team_has_email`), resend, revoke, change role, remove, reset second factor. Remove **and a demotion from
owner** revoke the open invites that admin sent `[M7]`; remove also cancels the `account_recoveries` the removed
admin opened that are still `open` (awaiting a second admin) → `cancelled`, audit `recovery.cancelled` (reason
`opener_removed`) `[M7]`. Each writes its audit row in the same transaction; mail through the outbox:
`admin-invite` (link, role, inviter's first name, expiry), `admin-second-factor-reset` (re-enrolment link),
`admin-role-changed` and `admin-removed` to the target `[M9]`, and `admin-owner-alert` to every other active owner
when an owner is invited or a 2FA reset happens `[M9]`, in `src/server/emails/registry.ts`, budget class
auth/security (never shed). The hourly `staff-invites-sweep` also sweeps expired admin invites (`swept_at`).

## 3. Audit log (step C)
- **Read wall `[M1]`:** drop `audit_logs_admin` (0077:154, any active admin reads every row incl. meta); new
  `audit_logs_owner_read` FOR SELECT TO moz_app USING `app_admin_role() = 'owner'`. Support's customer history
  (`listAdminCustomerAudit`, `src/server/repos/admin-customers.ts:343`) moves to definer
  `admin_customer_audit(p_user)` (NOLOGIN `moz_audit_customer`, column grants `action, actor_role, at, entity,
  entity_id`, never meta; the roles the customer page already allows; entity `user` = p_user, newest 20). The only
  other `audit_logs` reads (DSAR export, retention, partitions) run as worker/definers and are unchanged.
- **Catalogue** `src/lib/audit-catalog.ts`: every action name (98 today + this task's) → label, entity, SECURITY §12
  category (sign-in, role change, approval, reversal, redemption, offer publish, plan/payment, data export,
  view-as, PII read, system sweep, admin team, account state, …), `sensitive: boolean` and `freeText: string[]` (meta
  keys holding typed text, e.g. `reason`, `note`). A static test fails when an `action: "…"` literal in `src/` is
  missing from the catalogue, a catalogue entry has no use, or an `audit(…)` call passes a **non-literal** `action:`
  `[L5]` (keeps the filter list complete).
- **Read-time scrub `[M2]`:** free-text reasons pass `scrubAuditMeta` at write (e.g. `shop.suspend` `reason`,
  `src/server/services/admin-shops.ts:140`). At read, viewer and export run meta through `scrubAuditMeta` again; the
  viewer also masks, inside `freeText` keys, member IDs, emails, phones, postcodes and the display names of the
  row's actor and entity user (known at read time) → `[member id]`, `[name]`…; the export replaces each `freeText`
  value with `[free text, n chars]`.
- **Viewer** `/admin/audit`: filters actor (team member select + "System" + a pasted user id, uuid-validated), action
  (catalogue select, grouped by category), entity (+ entity id ≤ 64 chars), date from/to (UK days, Europe/London
  bounds; default the last 7 days; at most 366 days, so every query prunes partitions). 50 rows a page, keyset on
  `(at DESC, id DESC)` with an opaque base64url cursor (zod; a bad cursor → first page). Filters live in the URL
  (no PII can be typed into them: ids, names from the catalogue, dates). Rows: time, actor name + role (definer
  `audit_actor_names(uuid[])`, owner only, at most 50 ids (more → refused) `[L5]`, erased users "Former member"),
  action label, entity + id; a SidePanel shows the read-scrubbed meta. `ip_hash` is not shown. Empty state for no
  matches. Each page load is one `admin.read` row (entity `audit_logs`, meta: the filter names used, never values
  typed).
- **Index** (migration): `audit_logs_at_idx (at, id)` on the partitioned parent (cascades to partitions; small
  table today, so a plain CREATE INDEX inside the migration; noted in DECISIONS).
- **Export** `POST /api/admin/audit/export` (filters in the form body) `[L5]`: refused unless `Origin` is the app
  origin and `Sec-Fetch-Site`, when sent, is `same-origin`; owner only; step-up `audit-export` consumed, bound to the
  canonical filter string `[M2]`; range ≤ 92 days, ≤ 100 000 rows (more → "Narrow the range" before any byte is
  sent); count and stream in **one REPEATABLE READ READ ONLY transaction** (the streamed rows are exactly the counted
  ones) `[L5]`; streamed CSV via `src/lib/csv.ts` (formula-injection safe), columns at (ISO), actor_id, actor_role,
  action, entity, entity_id, meta (JSON, read-scrubbed `[M2]`). `Cache-Control: no-store`,
  `Content-Disposition: attachment`. Limit 5 / hour per admin, fail closed. Audit `audit.export` (range, filter
  names, row count).
- **Checklist test** `tests/integration/audit-checklist.test.ts`: for every catalogue entry marked sensitive in P0–P2
  (SECURITY §12 list), either a driver here performs the action on fresh fixtures and asserts exactly one row
  (action, entity, actor, no PII in meta), or the entry names an existing test (file + exact title) that asserts the
  row, and the test checks that title exists (sign-ins and view-as page views go through HTTP / page renders).
  Fails when a sensitive catalogue entry has neither.

## 4. System page (step D) — owner only
- Exists (P0-13): queues (depth, lag), outbox age, backups (last dump, WAL, base, restore drill; "P5" until
  `BACKUPS_ENABLED`), disk, DB size, SSE, email sends vs cap, quotas, partitions.
- **Worker heartbeat:** the snapshot's own age and the scheduler heartbeat; older than 180 s (the existing
  `schedulerStaleSec`, same as `/api/health/worker`) → a red row "Worker last seen 7 Dec 2026, 14:03 (12 min ago)";
  no snapshot at all → the existing message, red.
- **Failed jobs:** migration adds to `failed_jobs`: `status` (`failed | retrying | succeeded | discarded`, default
  failed), `retry_count` (int, 0), `retrying_since`, `resolved_by`, `resolution_note`; `recordFailedJob` sets status
  `failed` and keeps `retry_count` on re-failure. The table stays global (no moz_app grant). Definers owned by
  NOLOGIN `moz_ops_admin`, owner only: `failed_jobs_page(p_before_at, p_before_id, p_limit ≤ 50)` (queue, job name,
  job id, attempts, retry_count, failed at, status, error cut to 300 chars and re-redacted) and
  `failed_job_request(p_id, p_action)`: retry only from `failed` → `retrying` (retry_count + 1, `retrying_since`),
  **refused when the payload is `{"redacted":"erasure"}`** ("This job's data was erased; discard it") `[M6]`;
  discard only from `failed` → `discarded` (refused from `retrying`, `succeeded`, `discarded`: "This job was
  already retried"). Same transaction: audit (`job.retry` / `job.discard`) + outbox
  `ops:failed-job-action {failedJobId, action, retryCount}`.
- **Worker side** (`src/server/jobs/failed-job-action.ts`, SystemScope), **replay-safe `[M6]`:** acts only when the
  row is `retrying` and its `retry_count` equals the outbox payload's (a replayed or duplicate outbox row, e.g. after
  `pnpm relay --replay-since`, is a no-op). Retry → BullMQ `job.retry("failed", { resetAttemptsMade: false })`
  (explicit) on the original queue (attempts are not reset, so a job that fails again fails at once:
  `recordFailedJob` sets `failed`, attempts up); the job no longer in Redis (BullMQ keeps failed jobs 7 days) → back
  to `failed` with note "Job data expired; discard it" (the redacted payload can't be re-run). Discard →
  `job.remove()` if still there. A retried job that completes → `succeeded`, `resolved_at` (worker `completed` hook,
  only rows in `retrying`). **Stuck rows `[M6]`:** an hourly step returns rows `retrying` for more than 6 h to
  `failed` with note "Retry didn't report back". Worker outcomes are audited as system `[L6]`:
  `job.retry_succeeded`, `job.retry_failed_again`, `job.retry_unavailable`, `job.retry_stuck`.
- **Integrity:** open issue counts by check and the 10 oldest (`openIssueSummary` read under admin scope; an admin
  SELECT policy on `integrity_issues` if missing) + "Run reconciliation now" (the P1-17 `runIntegrityCheckAction`,
  3 / min); "Last run" from its heartbeat.

## 5. Award cap (step E, C-97)
- `/admin/content` gets its first card, "Platform cap per award": pence (£1.00–£100,000.00) and gold (1–100 000),
  the exact bounds of `award_cap()` (0029). zod in `src/lib/award-cap.ts` shared by form and service; out of bounds →
  field error, nothing saved. Owner: edit, after step-up `award-cap` bound to the new values `[L1]`; moderator:
  read-only value; others: no page.
- DB: a trigger on `content_settings` refuses an `award_cap` value that `award_cap()` would treat as invalid (so the
  database never silently falls back to the default after a bad write); 0029's RESTRICTIVE policies already refuse
  moderators. Audit `content.award_cap_update` (old and new pence/gold). Limit 10 / hour per admin.

## 6. Overview (step E) — screen 19
- One `adminRead` (one `admin.read` row, entity `overview`) calling a definer `admin_overview()` (NOLOGIN
  `moz_admin_overview`, any active admin, returns aggregates only, never rows; **column grants only, no PII column**
  (no names, emails, phones, member postcodes; shop postcode area only) `[L2]`): active / restricted / suspended
  shops, members (not erased), visits in the last 7 days + per day for 30 days (UK days), gold issued 7 days,
  applications waiting (count), plans expiring in ≤ 14 days, data requests due in ≤ 7 days or overdue, recoveries
  awaiting a second admin, active shops by postcode area (top 10 + "Other"). Target ≤ 150 ms on the P2-16 seed
  (200 shops, 50 000 members); a scale test.
- **Role filter in the definer `[L2]`:** `admin_overview()` reads `app_admin_role()` and returns NULL for every
  section the role may not see; the server page builds a per-role view model and hands client components only that
  (never the whole result). **Newest 5 pending applications** come from `listApplications`
  (`src/server/repos/application-reviews.ts`) with its own role check, not from `admin_overview()` `[L2]`.
  **60 s cache per role** in Redis (identical for every admin of a role; the `admin.read` row is still written per
  view; Redis down → computed live) `[L2]`.
- Sections by role: KPI row (all); applications table, newest 5 pending (owner, support, finance; links to the
  application); alerts: plans expiring (owner, finance), data requests due / recoveries waiting (owner, support),
  failed jobs, stale worker, open integrity issues (owner); activity chart + regions (all). Alerts for fraud and
  moderation join in P4 (an empty slot is not drawn). Empty states per section.

## 7. Rate limits (Redis sliding window, per admin user, all fail closed with the existing "try again shortly")
Invites + re-sends 10 / hour · role change, remove, 2FA reset 20 / hour · retry/discard 30 / 10 min · audit export
5 / hour · award cap 10 / hour · integrity run 3 / min (exists) · step-up attempts: the existing TOTP throttle.
Invite acceptance: the existing invite-page limits (per IP) apply to admin tokens too.

## 8. Failure modes
Redis down → step-up and limits refuse (UNAVAILABLE), nothing written; the overview cache is skipped · email provider
down → the invite row and outbox row exist, mail goes when the relay recovers; the owner can re-send · worker down →
retry/discard stay `retrying` / queued; the page says "queued" and the stale-worker row is red; after 6 h the row
returns to `failed` · BullMQ job expired → back to failed with the note · two owners demote each other at once →
one wins, the other gets "There must always be an admin owner" (or "try again" on 40001) · the invited account
already has a shop role → accept refused with a message to use another address · accept from outside the admin IP
allowlist → refused · overview definer error → the page shows the ErrorState, no partial numbers · audit export over
the row cap → refused before streaming · cross-site export POST → refused before any query.

## 9. Audit events (new; all in the action's transaction, meta without PII)
`admin.invite` (role, kind) · `admin.invite_resent` · `admin.invite_revoked` · `admin.invite_accepted` (role, kind,
`reactivated`) `[L6]` · `admin.invite_accept_refused` (status) `[L6]` · `admin.invite_enrolled` (enrolment under an
admin invite) `[L6]` · `admin.invite_credential_swept` `[L6]` · `admin.role_changed` (from, to, revoked invite
count) · `admin.removed` (revoked invite count, cancelled recovery count) · `admin.second_factor_reset` (revoked
re-enrol invite count) · `recovery.cancelled` (reason `opener_removed`) · `audit.export` · `job.retry` ·
`job.discard` · `job.retry_succeeded` / `job.retry_failed_again` / `job.retry_unavailable` / `job.retry_stuck`
(worker) `[L6]` · `content.award_cap_update` · `admin.read` for Overview, Team, Audit log, System reads.
`admin.read` meta never holds a typed value.

## 10. UI (DESIGN; existing primitives only: KpiCard, Sparkline, Table, Card, Badge, Chip, Select, TextField,
SidePanel, Modal, EmptyState, ErrorState, Skeleton, Toast; `StepUpDialog`, `ReasonDialog` from P2-13)
- Overview: KPI row, alerts list, applications table, activity chart (the P2-07 `DayCharts` line), regions list.
- Team: members table (role Badge, 2FA "On / Off / Passkey", actions menu), open invites, Invite modal → StepUpDialog.
- Audit log: filter bar (URL), table, row SidePanel, "Export CSV" button → StepUpDialog → POST (shows the 92-day /
  100k limits).
- System: new Worker, Failed jobs (table with Retry / Discard and statuses), Integrity cards.
- Content settings: Award cap card (save → StepUpDialog).
Screenshots 320 and 1440 (admin pages) of all five, inspected; plus the admin invite page at 320/390/1440.

## 11. Tests
- **Unit:** audit cursor encode/decode + filter parsing (bad cursor, range > 366 / > 92 days); catalogue static
  coverage incl. a non-literal `action:` fixture failing `[L5]`; read-time scrubber (`freeText` masking, export
  placeholder) `[M2]`; step-up purpose/target builders (each action its own purpose; a grant for one target or role
  refused for another) `[M3]`; award-cap zod bounds (±1 at each edge); overview role sections (view model per role
  has no hidden section) `[L2]`; System worker-stale row (179 / 181 s).
- **Integration:**
  - Invites: already admin (service message **and** a direct moz_app INSERT refused by the DB) `[M4]`, open invite
    exists, resend new token + old token dead, revoke, expiry 72 h join / 24 h reenrol (±1 min) `[M8]`, sweep;
    moz_app INSERT with `kind='reenrol'` or a `target_user_id` refused `[M4]`.
  - Accept: each refusal status incl. `ip_not_allowed` `[L4]`, each refusal audited `[L6]`; `join` inserts;
    re-activates a removed admin with the new role (`reactivated: true` in the audit meta) `[L6]`; `reenrol` only for
    its target; concurrent staff + admin accept for one account → one refused `[L3]`; `readInvitePage` per kind
    (staff invite closed for an admin, admin `join` open for a removed admin, `reenrol` open only for its target)
    `[L4]`.
  - C-123: an admin without TOTP can't enrol without an admin invite; can with one; the enrolment binds to that
    session for 1 h; an account **with** a verified factor gets no invite-bound enrolment `[M4]`.
  - Last owner `[H1]`: demote self, remove self; two owners demoting each other on two connections at READ COMMITTED
    and at REPEATABLE READ → exactly one commits, the other gets the constraint (RC) or 40001 (RR), each mapped to
    its message; a direct moz_app UPDATE that skips the service is refused the same way.
  - Role change and removal revoke the target's sessions and mail the target `[M9]`; removal and owner demotion
    revoke the invites that admin sent; removal cancels their open recoveries `[M7]`.
  - 2FA reset `[H2]` `[M9]`: factor, passkeys, trust-device verifications gone, sessions revoked, earlier re-enrol
    invite revoked and the new one sent, other owners alerted; refused for self, for a non-admin user id, for a
    removed admin; `moz_admin_2fa_reset` has no grant beyond its policies (catalog check: EXECUTE only to moz_app,
    no PUBLIC, search_path pinned).
  - Sweep `[M5]`: a credential kept while an open invite exists in the **other** table or an `admin_members` row
    exists; removed otherwise, with `admin.invite_credential_swept` for an admin invite.
  - admin_members INSERT/DELETE refused for moz_app; seed run twice still green `[L7]`.
  - Audit read wall `[M1]`: support, moderator and finance sessions `SELECT` from `audit_logs` → 0 rows (bypass
    attempts through the moz_app connection with their scope); support still sees the customer history through
    `admin_customer_audit` (no meta column).
  - Failed jobs: retry → retrying → fails again → failed, attempts up, retry_count 1; retry → succeeds → succeeded;
    discard of retrying / succeeded refused; expired BullMQ job → note; erased payload retry refused `[M6]`; a
    replayed outbox row (stale retry_count) is a no-op `[M6]`; `job.retry` called with `resetAttemptsMade: false`
    `[M6]`; a row `retrying` for 6 h + 1 min returns to failed, 5 h 59 min doesn't `[M6]`; each worker outcome
    audited `[L6]`.
  - Audit viewer keyset (no duplicates or gaps across pages at the same `at`), filters, `audit_actor_names` with 51
    ids refused `[L5]`; export: cap, formula escaping, step-up required and bound to the filters `[M2]`, cross-site
    `Origin` / `Sec-Fetch-Site: cross-site` refused `[L5]`, a `shop.suspend` reason holding a member's name and member
    ID → masked in the viewer, placeholder in the CSV `[M2]`, rows inserted during the stream not exported (count =
    rows) `[L5]`.
  - Award cap: bounds, audit row, step-up required `[L1]`, moderator refused by RLS, invalid write refused by the
    trigger.
  - Overview numbers on a known fixture; hidden sections NULL from the definer per role `[L2]`; second call within
    60 s served from cache `[L2]`; the audit checklist test.
- **Authz matrix** (`tests/authz/admin-team.authz.test.ts`, `audit.authz`, `system.authz`, `overview.authz`,
  `content.authz`): every action and route above × anonymous, customer, staff other shop, staff own shop, shop
  owner, admin owner, support, moderator, finance, view-as session.
- **E2E** (`tests/e2e/admin-team.spec.ts`, `admin-console.spec.ts`): owner invites a support admin → invite link
  (Mailpit) → password → TOTP enrolment → lands on /admin with support's nav; owner tries to demote themselves as the
  last owner → refused message; audit log filter by action finds the invite row, export (step-up) downloads a CSV;
  System page retry of a seeded failed job → "Retrying"; award cap saved (step-up) and shown; Overview renders every
  section.
- **Scale:** `admin_overview()` and the unfiltered audit first page on the 50k seed (`pnpm test:scale`).

## 12. Steps
- **A** this plan + brief tightening + design check. **A2** plan revised after the design check (this revision).
- **B** migration (admin_invites + guard incl. `[M4]`, expiry `[M8]`, admin_members lockdown + guard + keep-an-owner
  trigger with its own lock `[H1]`, `moz_admin_team` definers, `admin_reset_second_factor` under
  `moz_admin_2fa_reset` `[H2]`, per-user accept lock in both accept definers `[L3]`), step-up purposes `[M3]`, C-07
  gate for admin tokens (C-123 + no-factor rule `[M4]`), invite page per kind + IP allowlist at accept `[L4]`,
  shared credential sweep `[M5]`, services/actions incl. invite/recovery cascades `[M7]`, emails `[M9]`, audit events
  `[L6]`, sweep, Team page; integration + authz; seed/factory check `[L7]`.
- **C** audit read wall + `admin_customer_audit` definer `[M1]`, catalogue + static test (non-literal `[L5]`,
  `freeText`), read-time scrub `[M2]`, `at` index, viewer, actor names definer (≤ 50 ids `[L5]`), CSV export route
  (POST, same-origin, step-up, one REPEATABLE READ snapshot `[M2]` `[L5]`), checklist test.
- **D** failed_jobs columns + `moz_ops_admin` definers (erased-payload refusal) + replay-safe worker action job
  (`resetAttemptsMade: false`, stuck-row step) `[M6]` + completed hook + worker outcome audits `[L6]`, worker-stale
  row, integrity card + run button on System.
- **E** award cap (C-97: card, zod, trigger, audit, step-up `[L1]`) + Overview (`admin_overview()` definer with role
  NULLs and column grants, applications via their repo, 60 s cache `[L2]`, sections, scale test).
- **F** E2E specs, screenshots inspected, `pnpm gate:task`, `security-reviewer` on the task diff (checks every
  finding in §14 against its test), land.

## 13. Defaults taken (PRODUCT / SECURITY silent; DECISIONS "P2-15 plan: defaults", amended by "P2-15 plan revised
after the security design check")
1. Audit log viewer and export: admin owner only, enforced by RLS (`audit_logs_owner_read`); support's customer
   history through a meta-free definer. Export needs step-up `audit-export` (SECURITY §2 data export), is a
   same-origin POST, and meta is re-scrubbed at read (free text masked in the viewer, a placeholder in the CSV);
   5 / hour, ≤ 92 days, ≤ 100 000 rows, one snapshot.
2. One step-up purpose per action (`admin-invite`, `admin-role`, `admin-remove`, `admin-2fa-reset`, `audit-export`,
   `award-cap`), each bound to its target (incl. role / values); none for revoking an invite (it only removes access).
3. A removed admin returns only through a new invite. Removal **and demotion from owner** revoke the open invites
   that admin sent; removal cancels the account recoveries they opened that still await a second admin. The target is
   mailed on a role change or removal.
4. 2FA reset clears TOTP, backup codes, passkeys and trust-device records, revokes sessions and any earlier
   re-enrolment invite, and mails a new re-enrolment invite (24 h); only for an active admin, never one's own; runs
   under its own definer role; every other owner is alerted (also when an owner is invited).
5. One account can't be both an admin and shop staff (accept refuses either way, mirroring 0042; per-user lock).
6. Admin invites share the staff invite page and token format; expiry 72 h (`join`) / 24 h (`reenrol`); one open
   invite per address; invite-bound enrolment only for an account with no verified factor; the admin IP allowlist
   (C-24) applies at accept.
7. Overview: same page for every admin role; sections filtered in the definer (NULL when hidden); aggregates
   through one definer with column grants (no PII), newest applications via their repo; 60 s cache per role; one
   `admin.read` per view. Fraud and moderation alerts wait for P4 (brief).
8. Failed-job retry re-runs the BullMQ job (`resetAttemptsMade: false`); refused for an erased payload; after the
   7-day BullMQ retention only discard is possible; discard only from `failed`; the worker acts only on a matching
   `retrying` row (replay-safe); a row `retrying` for over 6 h returns to `failed`.
9. Award cap: bounds are exactly `award_cap()`'s; step-up `award-cap` (a money control); moderators see it
   read-only.
10. Worker shown stale after 180 s (the existing health threshold).

## 14. Design check findings (4 Dec 2026, on 5d21bb7) → where, test, step
| ID | Change (section) | Test (§11) | Step |
|---|---|---|---|
| H1 | keep-an-owner trigger takes `admin_owners` advisory lock + counts other owners FOR UPDATE; 40001 → "try again" (§2) | two connections at RC and RR; direct UPDATE | B |
| H2 | reset only for an active admin (FOR UPDATE), revokes earlier re-enrol invites, own role `moz_admin_2fa_reset`, policies per table, no PUBLIC, pinned search_path (§1, §2) | reset refusals; catalog check | B |
| M1 | `audit_logs_owner_read`; support history via `admin_customer_audit` (§3) | support / moderator / finance read 0 rows | C |
| M2 | step-up `audit-export`; read-time re-scrub, free text masked / placeholder (§1, §3) | name + member ID in a reason; step-up bound to filters | C |
| M3 | one purpose per action, targets incl. role (§1) | unit: grant for another target/role refused | B (C, E for theirs) |
| M4 | invite guard: no moz_app `reenrol`/target, no `join` for an active admin; enrolment only with no factor (§2) | direct INSERTs refused; account with factor refused | B |
| M5 | one "still needed" check over both invite tables + both member tables, both locked (§2) | credential kept by the other table's invite | B |
| M6 | erased payload refused; replay-safe worker; `resetAttemptsMade: false`; stuck > 6 h → failed (§4) | each, incl. 6 h ±1 min | D |
| M7 | owner demotion also revokes sent invites; removal cancels open recoveries (§2) | invites + recoveries after demotion / removal | B |
| M8 | expiry 72 h join / 24 h reenrol (§2) | ±1 min each | B |
| M9 | reset deletes trust-device `verifications`; target mailed on role change/removal; owners alerted (§2) | outbox rows + verifications gone | B |
| L1 | step-up `award-cap` (§5) | save without step-up refused | E |
| L2 | role NULLs in the definer, per-role view model, applications via repo, column grants, 60 s cache (§6) | per-role NULLs; cache hit | E |
| L3 | per-user advisory lock in both accept definers (§2) | concurrent staff + admin accept | B |
| L4 | `readInvitePage` by kind; IP allowlist at accept (§2) | per-kind page states; `ip_not_allowed` | B |
| L5 | non-literal `action:` fails; actor names ≤ 50; export POST + same-origin; one REPEATABLE READ snapshot (§3) | each | C |
| L6 | audit accept refusals, `reactivated` + role, enrolment, credential sweep, worker outcomes (§9) | rows asserted in the tests above | B, D |
| L7 | seed (moz_worker) and factories (owner) never insert as moz_app — confirmed (§2) | seed twice + release-check | B |
