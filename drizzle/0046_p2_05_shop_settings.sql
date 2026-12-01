-- P2-05 step C2 (PRODUCT §14 Settings): the shop's notification preferences (which events push to its team; P3-07
-- sends them) and the weekly owner email toggle (P3-12), per shop, all on by default. ADD COLUMN with a constant
-- default is a catalogue-only change (no table rewrite). The shop owner may change them (shops_team_guard).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "notify_requests" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "notify_owner_approvals" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "notify_feedback" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "weekly_email" boolean DEFAULT true NOT NULL;--> statement-breakpoint

-- ── shops: the owner may also write the four preferences ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.shops_team_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  -- What the shop owner may change on their shop, plus the column the DB maintains itself.
  owner_writable CONSTANT text[] := ARRAY['name', 'trading_name', 'category', 'description', 'address_line1',
    'address_line2', 'town', 'postcode', 'location', 'google_place_id', 'phone', 'vat_number', 'quick_picks',
    'notify_requests', 'notify_owner_approvals', 'notify_feedback', 'weekly_email', 'updated_at'];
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
$$;--> statement-breakpoint
