-- P2-03 Top 10% by spend: the shop's left members, left out of the ranking as a small set. (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "memberships_shop_left_idx" ON "memberships" USING btree ("shop_id") WHERE "memberships"."left_at" IS NOT NULL;
