CREATE INDEX CONCURRENTLY IF NOT EXISTS "uploads_owner_created_idx" ON "uploads" USING btree ("owner_user_id","created_at") WHERE "owner_user_id" IS NOT NULL;
