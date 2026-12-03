-- P2-14 (KI-117): validates the two foreign keys 0063 added NOT VALID (`admin_tasks_replacement_tag_id_nfc_tags_id_fk`,
-- `nfc_tags_batch_id_nfc_tag_batches_id_fk`; every existing row is NULL there, so nothing can fail) and the
-- `nfc_tags_public_id_format` check (every row's ID comes from the column default, which matches it). The backup
-- restore check refuses a database with an unvalidated foreign key (infra/backup/checks.sql §3). VALIDATE takes
-- SHARE UPDATE EXCLUSIVE: reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "admin_tasks" VALIDATE CONSTRAINT "admin_tasks_replacement_tag_id_nfc_tags_id_fk";--> statement-breakpoint
ALTER TABLE "nfc_tags" VALIDATE CONSTRAINT "nfc_tags_batch_id_nfc_tag_batches_id_fk";--> statement-breakpoint
ALTER TABLE "nfc_tags" VALIDATE CONSTRAINT "nfc_tags_public_id_format";
