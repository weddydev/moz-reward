-- P2-03: Customers table sorted by joined, newest first; keyset pages. (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "memberships_shop_joined_idx" ON "memberships" USING btree ("shop_id","joined_at" DESC NULLS LAST,"id" DESC NULLS LAST);
