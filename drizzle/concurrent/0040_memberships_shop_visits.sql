-- P2-03: Customers table sorted by visits, most first; keyset pages. (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "memberships_shop_visits_idx" ON "memberships" USING btree ("shop_id","purchase_count" DESC NULLS LAST,"id" DESC NULLS LAST);
