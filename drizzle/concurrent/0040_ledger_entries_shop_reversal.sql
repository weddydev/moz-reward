-- P2-03 Top 10% by spend: the shop's reversals, subtracted from the gross spend. (0040_p2_03_customers)
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ledger_entries_shop_reversal_idx" ON "ledger_entries" USING btree ("shop_id") WHERE "ledger_entries"."type" = 'reversal';
