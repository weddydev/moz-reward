-- P2-03: the Customers name search, an escaped ILIKE '%…%' on full_name (pg_trgm, created in 0040_p2_03_customers).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "customer_profiles_full_name_trgm_idx" ON "customer_profiles" USING gin ("full_name" gin_trgm_ops);
