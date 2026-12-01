-- P2-05 (FOLLOWUPS: 0044's NOT VALID keys; 0039's quick-picks check): validates the three composite upload keys
-- 0044 added NOT VALID (`shops_logo_upload_fk`, `shops_cover_upload_fk`, `receipts_photo_upload_fk`; every existing
-- row is NULL, so nothing can fail) and `shops_quick_picks_shape` (0039), now that the owner edits quick picks.
-- The backup restore check refuses a database with an unvalidated foreign key (infra/backup/checks.sql §3; CI
-- 46478697701). VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" VALIDATE CONSTRAINT "shops_logo_upload_fk";--> statement-breakpoint
ALTER TABLE "shops" VALIDATE CONSTRAINT "shops_cover_upload_fk";--> statement-breakpoint
ALTER TABLE "receipts" VALIDATE CONSTRAINT "receipts_photo_upload_fk";--> statement-breakpoint
ALTER TABLE "shops" VALIDATE CONSTRAINT "shops_quick_picks_shape";
