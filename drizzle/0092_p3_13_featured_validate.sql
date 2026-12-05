-- P3-13: validates the four checks 0091 added NOT VALID on featured_slots (featured_slots_payment_all, _amount,
-- _method, _reference_length). Every existing row has NULL in the new payment columns, so nothing can fail. VALIDATE
-- takes SHARE UPDATE EXCLUSIVE: reads and writes go on while it scans.
-- contract: none needed (validation only; no column, type or behaviour changes).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_payment_all";--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_amount";--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_method";--> statement-breakpoint
ALTER TABLE "featured_slots" VALIDATE CONSTRAINT "featured_slots_reference_length";
