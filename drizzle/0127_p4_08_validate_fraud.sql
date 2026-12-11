-- P4-08 step C: validate the fraud_flags foreign keys and CHECK and the wider game_sessions CHECKs added NOT VALID in
-- 0126 (SHARE UPDATE EXCLUSIVE: reads and writes go on). Every existing flag names only ids that exist (0126's
-- backfill checks each) and has no resolution on an open row; every game session meets the wider rules.
-- contract: none needed.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "fraud_flags" VALIDATE CONSTRAINT "fraud_flags_shop_id_shops_id_fk";--> statement-breakpoint
ALTER TABLE "fraud_flags" VALIDATE CONSTRAINT "fraud_flags_subject_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "fraud_flags" VALIDATE CONSTRAINT "fraud_flags_staff_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "fraud_flags" VALIDATE CONSTRAINT "fraud_flags_resolved_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "fraud_flags" VALIDATE CONSTRAINT "fraud_flags_resolution_shape";--> statement-breakpoint
ALTER TABLE "game_sessions" VALIDATE CONSTRAINT "game_sessions_shape";--> statement-breakpoint
ALTER TABLE "game_sessions" VALIDATE CONSTRAINT "game_sessions_reward";
