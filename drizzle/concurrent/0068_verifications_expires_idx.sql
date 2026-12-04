CREATE INDEX CONCURRENTLY IF NOT EXISTS "verifications_expires_idx" ON "verifications" USING btree ("expires_at");
