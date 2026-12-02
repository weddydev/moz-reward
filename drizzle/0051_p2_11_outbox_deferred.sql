-- P2-11: a job parked on purpose (email over the day's budget) is not "lost" until deferred_until + the sweep window.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "deferred_until" timestamp with time zone;
