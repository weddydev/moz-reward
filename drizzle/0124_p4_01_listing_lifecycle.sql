-- P4-01 step F: the marketplace's erasure and retention (plan docs/phases/P4-01-plan.md §5, §9 MUST 1/8; COMPLIANCE
-- §2.6 "Marketplace listings: 30 days after end", "Reveal logs: 12 months"; §2.7 "marketplace listings removed";
-- DECISIONS 10 Dec "P4-01 step F").
-- * Erasure: the update that erases a customer profile (customer_erase, running as moz_erasure) deletes, by trigger
--   and in the erasure's own transaction, the customer's listings (their photo rows and the reveals of them go by
--   cascade), every block they made or that names them, and their seller record; it releases their ready listing
--   photos (the erasure job deletes the files after the commit) and ends the URL of any photo still on its way.
--   customer_erase isn't replaced. Their own reveals of other people's listings stay, pseudonymous, until the
--   12-month rule (like the ledger).
-- * Retention: listings_retention_guard stops the worker deleting a listing sooner than 30 days after it ended (or,
--   never ended, expired); listing_reveals_retention_guard stops it deleting a reveal log sooner than 12 months.
--   A purged listing's own reveals go with it by cascade (the cascade runs as the table's owner, not the worker).
-- * listing_reveals_created_idx (the 12-month rule's scan) is built CONCURRENTLY: drizzle/concurrent/0124.
-- contract: none needed (new grants, policies and triggers; the only DELETEs are inside the erasure trigger's
-- function, on the marketplace rows of the customer being erased).
SET lock_timeout = '5s';--> statement-breakpoint

-- ── erasure: the profile's erasing update deletes the customer's marketplace rows ─────────────────────────────
GRANT SELECT (id, seller_id), DELETE ON listings TO moz_erasure;--> statement-breakpoint
CREATE POLICY listings_erasure ON listings AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (blocker_id, blocked_id), DELETE ON user_blocks TO moz_erasure;--> statement-breakpoint
CREATE POLICY user_blocks_erasure ON user_blocks AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (user_id), DELETE ON marketplace_sellers TO moz_erasure;--> statement-breakpoint
CREATE POLICY marketplace_sellers_erasure ON marketplace_sellers AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
-- 0074 gave (id, status, released_at) and UPDATE (released_at), with the uploads_erasure policy.
GRANT SELECT (owner_user_id, purpose, expires_at), UPDATE (expires_at) ON uploads TO moz_erasure;--> statement-breakpoint
CREATE FUNCTION public.listings_erase_seller() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.listings l WHERE l.seller_id = NEW.user_id;
  DELETE FROM public.user_blocks b WHERE b.blocker_id = NEW.user_id OR b.blocked_id = NEW.user_id;
  DELETE FROM public.marketplace_sellers s WHERE s.user_id = NEW.user_id;
  UPDATE public.uploads u SET released_at = now()
   WHERE u.owner_user_id = NEW.user_id AND u.purpose::text = 'listing' AND u.status = 'ready'
     AND u.released_at IS NULL;
  UPDATE public.uploads u SET expires_at = now()
   WHERE u.owner_user_id = NEW.user_id AND u.purpose::text = 'listing' AND u.status = 'issued'
     AND u.expires_at > now();
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listings_erase_seller() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_listings AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.listings_erase_seller();--> statement-breakpoint

-- ── retention: the worker deletes a listing 30 days after its end, a reveal log after 12 months ────────────
CREATE FUNCTION public.listings_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND coalesce(OLD.ended_at, OLD.expires_at) >= now() - interval '30 days' THEN
    RAISE EXCEPTION 'listings: the worker deletes a listing only 30 days after it ended'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listings_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listings_retention_guard BEFORE DELETE ON listings
  FOR EACH ROW EXECUTE FUNCTION public.listings_retention_guard();--> statement-breakpoint
CREATE FUNCTION public.listing_reveals_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND OLD.created_at >= now() - interval '12 months' THEN
    RAISE EXCEPTION 'listing_reveals: the worker deletes a reveal log only 12 months after it was made'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.listing_reveals_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listing_reveals_retention_guard BEFORE DELETE ON listing_reveals
  FOR EACH ROW EXECUTE FUNCTION public.listing_reveals_retention_guard();
