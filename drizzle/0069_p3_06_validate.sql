-- P3-06: validates what 0068 added NOT VALID (every existing code is a reward code, every offer complete). The backup
-- restore check refuses an unvalidated foreign key (KI-117).
-- contract: none needed (validation only).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "redemption_codes" VALIDATE CONSTRAINT "redemption_codes_offer_claim_id_offer_claims_id_fk";--> statement-breakpoint
ALTER TABLE "redemption_codes" VALIDATE CONSTRAINT "redemption_codes_one_subject";--> statement-breakpoint
ALTER TABLE "redemption_codes" VALIDATE CONSTRAINT "redemption_codes_window";--> statement-breakpoint
ALTER TABLE "offers" VALIDATE CONSTRAINT "offers_private_not_drop";--> statement-breakpoint
ALTER TABLE "offers" VALIDATE CONSTRAINT "offers_published_complete";
