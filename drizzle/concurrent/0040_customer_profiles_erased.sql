-- P2-03: erased customers, left out of every segment (anti-join on a tiny partial index). (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "customer_profiles_erased_idx" ON "customer_profiles" USING btree ("user_id") WHERE "customer_profiles"."erased_at" IS NOT NULL;
