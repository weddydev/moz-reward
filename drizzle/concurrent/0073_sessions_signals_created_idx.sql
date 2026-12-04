CREATE INDEX CONCURRENTLY IF NOT EXISTS "sessions_signals_created_idx" ON "sessions" USING btree ("created_at") WHERE "sessions"."ip_address" IS NOT NULL OR "sessions"."user_agent" IS NOT NULL;
