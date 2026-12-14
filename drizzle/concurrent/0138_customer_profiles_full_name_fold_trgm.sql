-- P4-10 (FOLLOWUPS L131): the shop Customers search on the folded name, moz_fold(full_name) LIKE '%…%' (pg_trgm;
-- moz_fold and unaccent created in 0136_p4_10_customer_search_fold). REINDEX after a Postgres major upgrade or an
-- unaccent.rules change (RUNBOOK).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "customer_profiles_full_name_fold_trgm_idx" ON "customer_profiles" USING gin (public.moz_fold("full_name") gin_trgm_ops);
