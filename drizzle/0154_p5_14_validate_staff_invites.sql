-- P5-14 fu-A-mfareset step A: validates 0153's two NOT VALID constraints (its own migration, the locking rule of
-- scripts/check-migrations.ts). Every row is a `join` with no target, so nothing can fail. All pending migrations run
-- in one transaction, so 0153's locks on staff_invites are still held here: anything using invites waits until it
-- commits (a small table, a short wait; lock_timeout bounds the wait for each lock). Without the validation the
-- backup check refuses the dump (infra/backup/checks.sql, foreign-keys).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "staff_invites" VALIDATE CONSTRAINT "staff_invites_target_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "staff_invites" VALIDATE CONSTRAINT "staff_invites_target_by_kind";
