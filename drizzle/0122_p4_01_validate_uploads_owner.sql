-- P4-01 step B: validate the `uploads` FK and CHECK added NOT VALID in 0121 (SHARE UPDATE EXCLUSIVE: reads and writes
-- go on). Every existing row has a shop and no owner (shop purposes only before 0121), so nothing fails.
-- contract: none needed.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "uploads" VALIDATE CONSTRAINT "uploads_owner_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "uploads" VALIDATE CONSTRAINT "uploads_owner_shape";
