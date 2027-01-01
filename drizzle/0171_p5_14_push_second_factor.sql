-- P5-14: a phone tied to a team account's password-only session gets no push (follow-up of fu-A-switches, 24 Dec). The
-- dispatcher reads whether the session passed its second factor (src/server/repos/push-dispatch.ts); only TOTP, a backup
-- code or a passkey sets it.
-- contract: none needed (one column grant; the release still running doesn't read the column). No row changes here.
SET lock_timeout = '5s';--> statement-breakpoint
GRANT SELECT (mfa_verified) ON sessions TO moz_worker;
