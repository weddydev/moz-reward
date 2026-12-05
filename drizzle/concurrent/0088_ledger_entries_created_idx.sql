CREATE INDEX CONCURRENTLY IF NOT EXISTS "ledger_entries_created_idx" ON "ledger_entries" USING btree ("created_at");
