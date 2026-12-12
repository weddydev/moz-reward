-- fix-qa-1212 Visitor 3: a shop's social links (Instagram, Facebook, TikTok, WhatsApp, X, website), edited by the owner
-- in Settings and shown as icons on the shop's page. `src/lib/social-links.ts` writes only canonical https links on
-- each network's own host and re-checks them on read. A new column with a constant default is metadata-only; the
-- CHECK (an object, at most ~2 KB) is added NOT VALID (every existing row holds `{}`) and validated later (FOLLOWUPS).
-- The shop owner may change it: shops_team_guard (0046) is re-created with 'social_links' in owner_writable; staff
-- still change nothing (tests/integration/shop-guard.test.ts).
-- contract: none needed (a new column with a default, a new constraint and a guard that allows one more column).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "social_links" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_social_links_shape" CHECK (jsonb_typeof("shops"."social_links") = 'object' AND octet_length("shops"."social_links"::text) <= 2000) NOT VALID;--> statement-breakpoint

-- ── shops: the owner may also write the social links ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.shops_team_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  -- What the shop owner may change on their shop, plus the column the DB maintains itself.
  owner_writable CONSTANT text[] := ARRAY['name', 'trading_name', 'category', 'description', 'address_line1',
    'address_line2', 'town', 'postcode', 'location', 'google_place_id', 'phone', 'vat_number', 'quick_picks',
    'notify_requests', 'notify_owner_approvals', 'notify_feedback', 'weekly_email', 'social_links',
    'updated_at'];
  is_owner boolean;
  writable text[];
BEGIN
  -- Its own IF: SQL doesn't promise to short-circuit OR, and the worker may not execute app_in_shop().
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF NOT public.app_in_shop() OR OLD.id IS DISTINCT FROM public.app_shop_id() THEN
    RETURN NEW;
  END IF;
  is_owner := public.app_shop_role() = 'owner';
  writable := CASE WHEN is_owner THEN owner_writable ELSE ARRAY['updated_at'] END;
  -- Removing a photo: the owner may clear the URL and its upload together, never set either.
  IF is_owner AND NEW.logo_url IS NULL AND NEW.logo_upload_id IS NULL THEN
    writable := writable || ARRAY['logo_url', 'logo_upload_id'];
  END IF;
  IF is_owner AND NEW.cover_url IS NULL AND NEW.cover_upload_id IS NULL THEN
    writable := writable || ARRAY['cover_url', 'cover_upload_id'];
  END IF;
  IF (to_jsonb(NEW) - writable) IS DISTINCT FROM (to_jsonb(OLD) - writable) THEN
    RAISE EXCEPTION 'shops: % may not change these columns',
      CASE WHEN is_owner THEN 'the shop owner' ELSE 'shop staff' END
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
