-- P3-14 step H: validate the `shop_notices.used_by` FK added NOT VALID in 0118 (SHARE UPDATE EXCLUSIVE: reads and writes
-- go on). Every row is NULL or set by the trigger from a real session user, so nothing fails.
-- contract: none needed.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shop_notices" VALIDATE CONSTRAINT "shop_notices_used_by_users_id_fk";
