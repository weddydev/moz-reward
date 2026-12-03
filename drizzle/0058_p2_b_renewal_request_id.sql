-- P2-B close, code review HIGH CR-H1 (3 Dec): a renewal re-submitted after a timeout or a double click wrote a
-- second payment and a second legal invoice and extended the plan twice (an extension can't be undone: the plans
-- guard only moves expiry later). Each renewal dialog now sends a request id; the payment stores it, UNIQUE, so the
-- second attempt's transaction fails on this key, rolls its extension back, and the service answers with the
-- first renewal (services/billing.ts recordRenewal). Activations need none: the application's status is the key.
-- contract: none needed (a nullable column and a unique constraint on a small append-only table; old code never
-- writes the column). The table is tiny (one row per payment), so the constraint's index builds within the 5 s lock.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_request_id_key" UNIQUE("request_id");--> statement-breakpoint
GRANT INSERT (request_id) ON payments TO moz_app;
