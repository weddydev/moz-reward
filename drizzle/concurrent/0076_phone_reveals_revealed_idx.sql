CREATE INDEX CONCURRENTLY IF NOT EXISTS "phone_reveals_revealed_idx" ON "phone_reveals" USING btree ("revealed_at");
