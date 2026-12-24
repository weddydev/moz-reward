-- P5-11 (DI-01 security review, LOW): validates the two country checks 0145 added NOT VALID, in a later release as the
-- locking rule asks (scripts/check-migrations.ts; pattern 0039 → 0045). Every row took the default 'GB' or was written
-- under the check, so nothing can fail. VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" VALIDATE CONSTRAINT "shops_country";--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_country";
