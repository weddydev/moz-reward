-- P3-D close code review M1 (DECISIONS 7 Dec "P3-D close M1"): the weekly owner email's send claims its row before
-- the provider call (`claimed_at`, a 15-minute lease) and releases it if the send fails, so a stalled-job redelivery
-- while a send is still at the provider skips instead of mailing the owner twice. Nullable, no default: existing rows
-- are unclaimed. Worker-only table (0110): the worker's grants and policy cover the new column.
-- contract: none needed (a new nullable column; the code that reads it ships with it).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "weekly_owner_emails" ADD COLUMN "claimed_at" timestamp with time zone;
