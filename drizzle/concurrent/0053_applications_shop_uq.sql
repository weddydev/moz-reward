CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "applications_shop_uq" ON "applications" USING btree ("shop_id");
