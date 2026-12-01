-- P2-03: Customers table sorted by last visit (or joined), newest first; keyset pages. (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "memberships_shop_recent_idx" ON "memberships" USING btree ("shop_id",(coalesce("last_visit_at", "joined_at")) DESC,"id" DESC NULLS LAST);
