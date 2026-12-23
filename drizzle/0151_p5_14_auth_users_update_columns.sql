-- P5-14 (P5-01 fix re-review LOW; SECURITY §3): the identity role (moz_auth) updates only the users columns it writes.
-- 0009 gave it UPDATE on the whole table. What writes users as moz_auth, in this release and the one still running:
-- * Better Auth (1.7.18, the endpoints of src/server/auth/routes.ts): email_verified (Google and email-link sign-in),
--   two_factor_enabled (TOTP enrolment), name (/update-user, the only field our hook lets through), updated_at (with each).
--   It never sends a column it doesn't know (blocked_at, erased_at) or one that didn't change (id, created_at).
-- * Our code: src/server/repos/staff.ts, an invite's name and two_factor_enabled when an invite is undone.
-- * sessions_mark_sign_in (0076), which runs as the role that adds the session: last_sign_in_at, inactive_flagged_at.
-- Changing an email address, blocking and erasing stay with their own definers (0071, 0073, 0074).
-- Turning on a library feature that writes another column (an email change, a profile picture from Google) needs a grant
-- here first: tests/integration/rls.test.ts lists the columns.
-- * SELECT … FOR UPDATE needs UPDATE on one column only, and SELECT, INSERT and DELETE are unchanged.
-- * One transaction: no statement sees the role without its columns. No row is read or changed.
-- contract: none needed by the linter (a narrower grant that every write of both releases fits, see above).
SET lock_timeout = '5s';--> statement-breakpoint
REVOKE UPDATE ON users FROM moz_auth;--> statement-breakpoint
GRANT UPDATE (name, email_verified, two_factor_enabled, last_sign_in_at, inactive_flagged_at, updated_at)
  ON users TO moz_auth;
