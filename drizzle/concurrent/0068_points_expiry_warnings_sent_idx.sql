CREATE INDEX CONCURRENTLY IF NOT EXISTS "points_expiry_warnings_sent_idx" ON "points_expiry_warnings" USING btree ("sent_at");
