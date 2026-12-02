-- C-125 (security review MEDIUM, 30 Nov; SECURITY §4, §8): moz_worker got every table by 0009 (`ALL TABLES` +
-- default privileges), so the worker and the seed CLI could read the identity tables' secrets: session tokens,
-- password hashes, OAuth tokens, TOTP secrets and backup codes, magic-link values. Narrowed to what they use:
-- * the invite sweep (P2-04, src/server/repos/staff.ts `sweepInviteCredential`) deletes an unaccepted invitee's
--   password account, authenticator, passkeys and sessions by `user_id` (`provider_id` for the account);
-- * the seed (src/server/db/demo-seed.ts) inserts demo password accounts and authenticators, and its staging check
--   (`privilegedWithoutTotp`) reads `accounts (user_id, provider_id)` and `two_factors (id, user_id, verified)`;
-- * `verifications` is Better Auth's alone (moz_auth): nothing else.
-- Deleting a user cascades through the foreign keys as the tables' owner, so `db:seed --reset` needs no grant here.
-- INSERT without SELECT is enough for the seed (no RETURNING, no ON CONFLICT on these tables). Default privileges
-- stay (new tables still reach the worker); a new identity-like column is caught by the rls.test.ts catalog test.
-- contract: narrows privileges only; no app or worker path reads, updates or inserts beyond these grants (test:int).
SET lock_timeout = '5s';--> statement-breakpoint
REVOKE ALL ON sessions, accounts, two_factors, verifications, passkeys FROM moz_worker;--> statement-breakpoint
GRANT SELECT (id, user_id, provider_id) ON accounts TO moz_worker;--> statement-breakpoint
GRANT INSERT, DELETE ON accounts TO moz_worker;--> statement-breakpoint
GRANT SELECT (id, user_id, verified) ON two_factors TO moz_worker;--> statement-breakpoint
GRANT INSERT, DELETE ON two_factors TO moz_worker;--> statement-breakpoint
GRANT SELECT (id, user_id) ON sessions TO moz_worker;--> statement-breakpoint
GRANT DELETE ON sessions TO moz_worker;--> statement-breakpoint
GRANT SELECT (id, user_id) ON passkeys TO moz_worker;--> statement-breakpoint
GRANT DELETE ON passkeys TO moz_worker;
