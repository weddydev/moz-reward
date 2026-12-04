-- P2-13 step H2: validates the foreign key 0078 added NOT VALID. Memberships are never deleted in production, so every
-- code names one; a code whose membership is gone (only possible after a hand-made delete, e.g. an old demo account)
-- has no member to show it to and is removed first, so the validation can't stop a release. The backup restore check
-- refuses an unvalidated foreign key (KI-117).
-- contract: none needed (validation only).
SET lock_timeout = '5s';--> statement-breakpoint
DELETE FROM "redemption_codes" c
 WHERE NOT EXISTS (SELECT 1 FROM "memberships" m WHERE m.id = c.membership_id);--> statement-breakpoint
ALTER TABLE "redemption_codes" VALIDATE CONSTRAINT "redemption_codes_membership_id_memberships_id_fk";
