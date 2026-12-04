# P2-15 plan: admin team, audit log, overview, System page (+ award cap)

_Written 4 Dec 2026 (step A, lane B). Brief: `docs/phases/P2.md` P2-15 (tightened in the same commit: measurable
criteria, edge cases, tests, verify per page). Carried in: C-97 (award cap, CARRIED_LATER), C-123 (admin invites get
the C-07 invite-bound TOTP enrolment, PROGRESS). No FOLLOWUPS line is tagged P2-15. DECISIONS lines that name P2-15:
invoice settings stay owner-only (nothing on the Team page touches them); finance does not get a re-send button here
(no change). Security-relevant (CLAUDE.md §4): `security-reviewer` design check on this plan before step B; numbers
in brackets will refer to its findings._

## 1. Who may do what (deny by default; authz matrix rows for every action and route)
| Page / action | Who | Step-up (TOTP, purpose `admin-team`, 5 min, single use, bound to session + target) |
|---|---|---|
| `/admin` Overview (each section filtered by role, §6) | every admin role | – |
| `/admin/team` read (members, 2FA status, open invites) | admin owner | – |
| Invite an admin (email, role incl. owner) | admin owner | yes, target `invite:<email key>` |
| Re-send an open invite (new token, 7 days again) | admin owner | yes, target the invite id |
| Revoke an open invite | admin owner | – (removes access) |
| Change an admin's role | admin owner | yes, target the admin's user id |
| Remove an admin (deactivate) | admin owner | yes, target the admin's user id |
| Reset an admin's second factor (not their own) | admin owner | yes, target the admin's user id |
| `/admin/audit` viewer | admin owner | – |
| Audit CSV export (`GET /api/admin/audit/export`) | admin owner | – (rate-limited, audited; Defaults) |
| `/admin/system` read | admin owner (route already owner-only, P0-13) | – |
| Failed job: retry, discard | admin owner | – |
| Run reconciliation now (`integrity.run`, exists) | admin owner | – |
| Award cap edit (`/admin/content`, C-97) | admin owner; moderator sees the value read-only | – |
| Accept an admin invite (`/staff/invite`, the shared invite page) | the invited address's own account, after the invite-bound enrolment | – |
Support, moderator, finance: FORBIDDEN on everything above except Overview (and the read-only cap for moderator).
Customers, shop staff/owners, anonymous and view-as sessions: FORBIDDEN on all of it. `*_by` columns always come from
`app.user_id`, never from input.

## 2. Team (step B)
**Data (migration 0081, renumbered by `pnpm parallel:migrations` if lane A lands first):**
- `admin_invites` (id, email lower-cased + CHECK as `staff_invites`, role `admin_role`, kind `join | reenrol`,
  target_user_id (reenrol only), token_hash (SHA-256 of 32 random bytes, CHECK shape), expires_at = now() + 7 days,
  invited_by, send_count, enrolled_user_id, enrolled_session_id, enrolled_at, credential_user_id, accepted_at,
  accepted_by, revoked_at, revoked_by, swept_at, timestamps). Partial unique index: one open invite per email.
  RLS + FORCE; moz_app SELECT/INSERT/UPDATE only for `app_admin_role() = 'owner'`; guard trigger copied from
  `staff_invites_guard` (insert sets no server columns, `invited_by = app_user_id()`, exact 7 days; update = re-send
  or revoke only; a closed invite never changes). No DELETE for moz_app.
- `admin_members` lockdown: revoke INSERT and DELETE from moz_app (rows come only from `admin_invite_accept`);
  UPDATE only of `role`, `active` by the owner, through a guard: no re-activation by UPDATE (a removed admin comes
  back by a new invite), no change of `user_id`/`invited_by`/`created_at`. The 0006 trigger already revokes the
  target's sessions on any role/active change.
- **Last-owner protection:** `admin_members_keep_an_owner` (AFTER UPDATE OF role, active OR DELETE, like
  `shop_staff_keep_an_owner`): refuses when no active owner would remain. The service first locks every active owner
  row `FOR UPDATE` (`admin_lock_owners()`), so two owners demoting each other at once can't both pass.
- NOLOGIN definer role `moz_admin_team` (column grants only) owns: `admin_team()` (owner only: user id, name, email,
  role, active, TOTP on/off, passkey count, added, invited-by name; open invites with their address, role, sent
  count and expiry), `admin_invite_preview / _mark_credential / _mark_enrolled / _accept` (EXECUTE for moz_auth only, the
  exact checks of the 0042 staff definers), `admin_reset_second_factor(p_user)` (owner only, never self: deletes
  `two_factors` and `passkeys`, sets `users.two_factor_enabled = false`, deletes the user's sessions, writes the
  re-enrolment invite in the same transaction), `admin_team_has_email(p_email)` (owner only, boolean: already an
  admin, or an open invite).
- `admin_invite_accept` refuses: unknown / revoked / expired / accepted (each its own status); the account's email ≠
  invite email; a blocked, erased or erasure-pending account; an account with an active `shop_staff` row
  (`wrong_account`, mirrors `staff_invite_accept` refusing admins; Defaults); no verified TOTP (`no_totp`); a session
  that is neither MFA-verified nor the session the invite-bound enrolment created within 1 h (`needs_sign_in`).
  `join`: inserts the `admin_members` row (or re-activates a removed one with the invite's role); `reenrol`: only for
  `target_user_id`, row must exist and be active, nothing else changes.
**C-123 (C-07 binding for admins):** `inviteAllowsEnrolment` / `recordInviteEnrolment` (src/server/auth/
invite-enrolment.ts) look the held token up in `staff_invites` then `admin_invites` (same token shape, unique
random tokens). Nothing else lets an account enrol a second factor: an admin without TOTP (new, or after a reset)
can enrol only from an open admin invite naming their address. The invite page `/staff/invite` serves both kinds
("Join the Moz Rewards admin team as Support"); the password step (`startInviteAccount`) and C-25 credential trigger
are reused unchanged.
**Services / actions** (`src/server/services/admin-team.ts`, `src/features/admin/team/actions.ts`): invite (zod
email ≤ 254, role enum; "already on the team" / "an invite is already open" friendly messages from
`admin_team_has_email`), resend, revoke, change role, remove (also revokes the open invites that admin sent;
Defaults), reset second factor. Each writes its audit row in the same transaction; mail through the outbox:
`admin-invite` (link, role, inviter's first name, expiry) and `admin-second-factor-reset` (re-enrolment link) in
`src/server/emails/registry.ts`, budget class auth/security (never shed). The hourly `staff-invites-sweep` also
sweeps expired admin invites (`swept_at`).

## 3. Audit log (step C)
- **Catalogue** `src/lib/audit-catalog.ts`: every action name (98 today + this task's) → label, entity, SECURITY §12
  category (sign-in, role change, approval, reversal, redemption, offer publish, plan/payment, data export,
  view-as, PII read, system sweep, admin team, account state, …) and `sensitive: boolean`. A static test fails when
  an `action: "…"` literal in `src/` is missing from the catalogue or a catalogue entry has no use (keeps the filter
  list complete).
- **Viewer** `/admin/audit`: filters actor (team member select + "System" + a pasted user id, uuid-validated), action
  (catalogue select, grouped by category), entity (+ entity id ≤ 64 chars), date from/to (UK days, Europe/London
  bounds; default the last 7 days; at most 366 days, so every query prunes partitions). 50 rows a page, keyset on
  `(at DESC, id DESC)` with an opaque base64url cursor (zod; a bad cursor → first page). Filters live in the URL
  (no PII can be typed into them: ids, names from the catalogue, dates). Rows: time, actor name + role (definer
  `audit_actor_names(uuid[])`, owner only, erased users "Former member"), action label, entity + id; a SidePanel shows
  the scrubbed meta. `ip_hash` is not shown. Empty state for no matches. Each page load is one `admin.read` row
  (entity `audit_logs`, meta: the filter names used, never values typed).
- **Index** (migration): `audit_logs_at_idx (at, id)` on the partitioned parent (cascades to partitions; small
  table today, so a plain CREATE INDEX inside the migration; noted in DECISIONS).
- **Export** `GET /api/admin/audit/export?…same filters…`: owner only, range ≤ 92 days, ≤ 100 000 rows (more →
  "Narrow the range" before any byte is sent), streamed CSV via `src/lib/csv.ts` (formula-injection safe), columns
  at (ISO), actor_id, actor_role, action, entity, entity_id, meta (JSON). `Cache-Control: no-store`,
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
  failed), `retry_count` (int, 0), `resolved_by`, `resolution_note`; `recordFailedJob` sets status `failed` and keeps
  `retry_count` on re-failure. The table stays global (no moz_app grant). Definers owned by NOLOGIN `moz_ops_admin`,
  owner only: `failed_jobs_page(p_before_at, p_before_id, p_limit ≤ 50)` (queue, job name, job id, attempts,
  retry_count, failed at, status, error cut to 300 chars and re-redacted) and `failed_job_request(p_id, p_action)`:
  retry only from `failed` → `retrying` (retry_count + 1); discard only from `failed` → `discarded` (refused from
  `retrying`, `succeeded`, `discarded`: "This job was already retried"). Same transaction: audit (`job.retry` /
  `job.discard`) + outbox `ops:failed-job-action {failedJobId}`.
- **Worker side** (`src/server/jobs/failed-job-action.ts`, SystemScope): retry → BullMQ `job.retry("failed")` on
  the original queue (attempts are not reset, so a job that fails again fails at once: `recordFailedJob` sets
  `failed`, attempts up); the job no longer in Redis (BullMQ keeps failed jobs 7 days) → back to `failed` with note
  "Job data expired; discard it" (the redacted payload can't be re-run). Discard → `job.remove()` if still there.
  A retried job that completes → `succeeded`, `resolved_at` (worker `completed` hook, only rows in `retrying`).
- **Integrity:** open issue counts by check and the 10 oldest (`openIssueSummary` read under admin scope; an admin
  SELECT policy on `integrity_issues` if missing) + "Run reconciliation now" (the P1-17 `runIntegrityCheckAction`,
  3 / min); "Last run" from its heartbeat.

## 5. Award cap (step E, C-97)
- `/admin/content` gets its first card, "Platform cap per award": pence (£1.00–£100,000.00) and gold (1–100 000),
  the exact bounds of `award_cap()` (0029). zod in `src/lib/award-cap.ts` shared by form and service; out of bounds →
  field error, nothing saved. Owner: edit; moderator: read-only value; others: no page.
- DB: a trigger on `content_settings` refuses an `award_cap` value that `award_cap()` would treat as invalid (so the
  database never silently falls back to the default after a bad write); 0029's RESTRICTIVE policies already refuse
  moderators. Audit `content.award_cap_update` (old and new pence/gold). Limit 10 / hour per admin.

## 6. Overview (step E) — screen 19
- One `adminRead` (one `admin.read` row, entity `overview`) calling a definer `admin_overview()` (NOLOGIN
  `moz_admin_overview`, any active admin, returns aggregates only, never rows): active / restricted / suspended shops,
  members (not erased), visits in the last 7 days + per day for 30 days (UK days), gold issued 7 days, applications
  waiting, plans expiring in ≤ 14 days, data requests due in ≤ 7 days or overdue, recoveries awaiting a second admin,
  active shops by postcode area (top 10 + "Other"). Target ≤ 150 ms on the P2-16 seed (200 shops, 50 000 members);
  a scale test.
- Sections by role: KPI row (all); applications table, newest 5 pending (owner, support, finance; links to the
  application); alerts: plans expiring (owner, finance), data requests due / recoveries waiting (owner, support),
  failed jobs, stale worker, open integrity issues (owner); activity chart + regions (all). Alerts for fraud and
  moderation join in P4 (an empty slot is not drawn). Empty states per section.

## 7. Rate limits (Redis sliding window, per admin user, all fail closed with the existing "try again shortly")
Invites + re-sends 10 / hour · role change, remove, 2FA reset 20 / hour · retry/discard 30 / 10 min · audit export
5 / hour · award cap 10 / hour · integrity run 3 / min (exists) · step-up attempts: the existing TOTP throttle.
Invite acceptance: the existing invite-page limits (per IP) apply to admin tokens too.

## 8. Failure modes
Redis down → step-up and limits refuse (UNAVAILABLE), nothing written · email provider down → the invite row and
outbox row exist, mail goes when the relay recovers; the owner can re-send · worker down → retry/discard stay
`retrying` / queued; the page says "queued" and the stale-worker row is red · BullMQ job expired → back to failed
with the note · two owners demote each other at once → one wins, the other gets "There must always be an admin
owner" · the invited account already has a shop role → accept refused with a message to use another address ·
overview definer error → the page shows the ErrorState, no partial numbers · audit export over the row cap → refused
before streaming.

## 9. Audit events (new; all in the action's transaction, meta without PII)
`admin.invite` (role, kind) · `admin.invite_resent` · `admin.invite_revoked` · `admin.invite_accepted` ·
`admin.role_changed` (from, to) · `admin.removed` (revoked invite count) · `admin.second_factor_reset` ·
`audit.export` · `job.retry` · `job.discard` · `job.retry_unavailable` (worker) · `content.award_cap_update` ·
`admin.read` for Overview, Team, Audit log, System reads. `admin.read` meta never holds a typed value.

## 10. UI (DESIGN; existing primitives only: KpiCard, Sparkline, Table, Card, Badge, Chip, Select, TextField,
SidePanel, Modal, EmptyState, ErrorState, Skeleton, Toast; `StepUpDialog`, `ReasonDialog` from P2-13)
- Overview: KPI row, alerts list, applications table, activity chart (the P2-07 `DayCharts` line), regions list.
- Team: members table (role Badge, 2FA "On / Off / Passkey", actions menu), open invites, Invite modal → StepUpDialog.
- Audit log: filter bar (URL), table, row SidePanel, "Export CSV" button (shows the 92-day / 100k limits).
- System: new Worker, Failed jobs (table with Retry / Discard and statuses), Integrity cards.
- Content settings: Award cap card.
Screenshots 320 and 1440 (admin pages) of all five, inspected; plus the admin invite page at 320/390/1440.

## 11. Tests
- **Unit:** audit cursor encode/decode + filter parsing (bad cursor, range > 366 / > 92 days); catalogue static
  coverage; award-cap zod bounds (±1 at each edge); overview role sections; System worker-stale row (179 / 181 s).
- **Integration:** invites (already admin, open invite exists, resend new token + old token dead, revoke, expiry,
  sweep); accept (each refusal status, `join` inserts, re-activates a removed admin with the new role, `reenrol` only
  for its target); C-123 (an admin without TOTP can't enrol without an admin invite; can with one; the enrolment
  binds to that session for 1 h); last owner (demote self, remove self, two concurrent demotions → one refused);
  role change and removal revoke the target's sessions; 2FA reset (factor + passkeys gone, sessions revoked, re-enrol
  invite sent, self refused); admin_members INSERT/DELETE refused for moz_app; failed jobs (retry → retrying → fails
  again → failed, attempts up, retry_count 1; retry → succeeds → succeeded; discard of retrying / succeeded refused;
  expired BullMQ job → note); audit viewer keyset (no duplicates or gaps across pages at the same `at`), filters,
  export cap and formula escaping; award cap (bounds, audit row, moderator refused by RLS, invalid write refused by
  the trigger); overview numbers on a known fixture; the audit checklist test.
- **Authz matrix** (`tests/authz/admin-team.authz.test.ts`, `audit.authz`, `system.authz`, `overview.authz`,
  `content.authz`): every action and route above × anonymous, customer, staff other shop, staff own shop, shop
  owner, admin owner, support, moderator, finance, view-as session.
- **E2E** (`tests/e2e/admin-team.spec.ts`, `admin-console.spec.ts`): owner invites a support admin → invite link
  (Mailpit) → password → TOTP enrolment → lands on /admin with support's nav; owner tries to demote themselves as the
  last owner → refused message; audit log filter by action finds the invite row, export downloads a CSV; System
  page retry of a seeded failed job → "Retrying"; award cap saved and shown; Overview renders every section.
- **Scale:** `admin_overview()` and the unfiltered audit first page on the 50k seed (`pnpm test:scale`).

## 12. Steps
- **A** this plan + brief tightening + design check.
- **B** migration (admin_invites, admin_members lockdown + guard + keep-an-owner, `moz_admin_team` definers),
  C-07 gate for admin tokens (C-123), invite page for both kinds, services/actions, emails, sweep, Team page;
  integration + authz.
- **C** audit catalogue + static test, `at` index, viewer, actor names definer, CSV export route, checklist test.
- **D** failed_jobs columns + `moz_ops_admin` definers + worker action job + completed hook, worker-stale row,
  integrity card + run button on System.
- **E** award cap (C-97: card, zod, trigger, audit) + Overview (`admin_overview()` definer, sections, scale test).
- **F** E2E specs, screenshots inspected, `pnpm gate:task`, `security-reviewer` on the task diff, land.

## 13. Defaults taken (PRODUCT / SECURITY silent; DECISIONS "P2-15 plan: defaults")
1. Audit log viewer and export: admin owner only (PRODUCT §2 gives the log to no other role; the route was already
   owner-only). No step-up on export (meta is scrubbed and pseudonymous); 5 / hour, ≤ 92 days, ≤ 100 000 rows.
2. Step-up `admin-team` for invite, re-send, role change, removal and 2FA reset (SECURITY §2 "admin team changes");
   none for revoking an invite (it only removes access).
3. A removed admin returns only through a new invite; their open sent invites are revoked on removal.
4. 2FA reset clears TOTP, backup codes and passkeys, revokes sessions and mails a re-enrolment invite (7 days); an
   owner can't reset their own factor.
5. One account can't be both an admin and shop staff (accept refuses either way, mirroring 0042).
6. Admin invites share the staff invite page, token format and 7-day expiry; one open invite per address.
7. Overview: same page for every admin role, sections hidden by role; aggregates through one definer; one
   `admin.read` per view. Fraud and moderation alerts wait for P4 (brief).
8. Failed-job retry re-runs the BullMQ job (attempts not reset); after the 7-day BullMQ retention only discard is
   possible. Discard is allowed only from `failed`.
9. Award cap: bounds are exactly `award_cap()`'s; no step-up; moderators see it read-only.
10. Worker shown stale after 180 s (the existing health threshold).
