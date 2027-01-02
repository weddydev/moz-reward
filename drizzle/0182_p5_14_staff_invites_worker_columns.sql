-- P5-14 (batch 20 review): on team invites (`staff_invites`, `join` and `reenrol`) the worker may write only the columns
-- its two hourly clean-ups write, as `admin_invites` has it (0086, 0168). `sweepInviteCredential` marks `swept_at`;
-- `clearClosedInviteAddresses` puts the placeholder in `email` and closes an expired invite (`revoked_at`); `updated_at`
-- goes with every write. The mail jobs that make a new link run as moz_app under the sender's own scope, enrolling,
-- accepting, resets and erasure through definers of their own roles, so nothing of the worker's needs another column.
-- The release still running writes the same four columns. SELECT, INSERT, DELETE and the guards (0181) stay as they are.
-- contract: none needed (no column or data changes).
SET lock_timeout = '5s';--> statement-breakpoint
REVOKE UPDATE ON staff_invites FROM moz_worker;--> statement-breakpoint
GRANT UPDATE (email, revoked_at, swept_at, updated_at) ON staff_invites TO moz_worker;
