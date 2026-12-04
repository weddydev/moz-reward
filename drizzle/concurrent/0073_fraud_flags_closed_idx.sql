CREATE INDEX CONCURRENTLY IF NOT EXISTS "fraud_flags_closed_idx" ON "fraud_flags" USING btree ("closed_at") WHERE "fraud_flags"."closed_at" IS NOT NULL;
