-- P5-14 (follow-up 510, IC-5 security review): validates the seven checks 0165 added NOT VALID, in a later release as the
-- locking rule asks (scripts/check-migrations.ts; pattern 0145 → 0158). Every row took the default 'GBP', was written
-- under the check, or met the narrower one it replaced, so nothing can fail. VALIDATE takes SHARE UPDATE EXCLUSIVE:
-- reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "invoices" VALIDATE CONSTRAINT "invoices_currency";--> statement-breakpoint
ALTER TABLE "invoices" VALIDATE CONSTRAINT "invoices_vat_gbp_only";--> statement-breakpoint
ALTER TABLE "payments" VALIDATE CONSTRAINT "payments_currency";--> statement-breakpoint
ALTER TABLE "payments" VALIDATE CONSTRAINT "payments_amount";--> statement-breakpoint
ALTER TABLE "credit_notes" VALIDATE CONSTRAINT "credit_notes_total";--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_currency";--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_amount";
