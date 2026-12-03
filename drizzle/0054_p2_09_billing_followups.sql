-- P2-09 follow-ups to 0053 (CI 46956928831):
-- * validates the keys and CHECKs 0053 added NOT VALID on `applications` (every existing row passes: none is
--   decided before P2-09). The backup restore check refuses an unvalidated foreign key (infra/backup/checks.sql §3,
--   KI-117). VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes go on while it scans;
-- * `application_notes` is append-only for rows already (reject_mutation); TRUNCATE is refused too, as on every
--   other append-only table;
-- * the invoice counter's one row can't be deleted (a deleted counter would restart the numbers; the unique number
--   would then refuse every issue), as its TRUNCATE is already refused;
-- * `invoice_settings.updated_at` moves with every update (set_updated_at, as every table with the column); the
--   owner's UPDATE policy checks `updated_at = now()`, which the trigger's now() satisfies.
-- contract: none needed (validation and guard triggers only; no column, type or behaviour change for valid writes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_shop_id_shops_id_fk";--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_rejected_reason";--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_approved_shop";--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_reviewed";--> statement-breakpoint
CREATE TRIGGER application_notes_no_truncate BEFORE TRUNCATE ON application_notes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER invoice_counter_no_delete BEFORE DELETE ON invoice_counter
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();--> statement-breakpoint
CREATE TRIGGER invoice_settings_set_updated_at BEFORE UPDATE ON invoice_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
