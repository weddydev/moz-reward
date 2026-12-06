-- P3-07 step B: the push dispatcher claims a delivery for one attempt with a short lease, so two jobs for the same
-- notification (a producer re-run with the same dedupe key) can't send it at the same time (security design MUST 10).
-- Cleared when the attempt settles; only a pending delivery holds one. The CHECK is NOT VALID (migration rule): it
-- binds every new and updated row, and no existing row can break it (the column starts NULL everywhere).
-- contract: none needed (a nullable column on a new, worker-only table).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD COLUMN "claimed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_claim" CHECK ("claimed_until" IS NULL OR "status" = 'pending') NOT VALID;
