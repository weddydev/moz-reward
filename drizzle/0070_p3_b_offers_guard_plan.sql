-- P3-B close (QA blocker, KI-205): claims failed with 42501 once a connection reused the guard's plan.
CREATE OR REPLACE FUNCTION public.offers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  admin_writable CONSTANT text[] := ARRAY['status', 'removed_at', 'removed_reason', 'updated_at', 'local_date'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'live') OR NEW.claimed_count <> 0 OR NEW.ended_at IS NOT NULL
       OR NEW.removed_at IS NOT NULL OR NEW.removed_reason IS NOT NULL THEN
      RAISE EXCEPTION 'offers: a new offer is a draft or live, with nothing claimed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.id <> OLD.id OR NEW.shop_id <> OLD.shop_id OR NEW.kind <> OLD.kind
       OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
      RAISE EXCEPTION 'offers: an offer''s shop, kind and author never change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'draft' AND NEW.status = 'live')
         OR (OLD.status = 'live' AND NEW.status = 'ended')
         OR (OLD.status IN ('live', 'ended') AND NEW.status = 'removed'
             AND public.app_scope() IS DISTINCT FROM 'shop'
             AND (current_user <> 'moz_app' OR public.app_scope() = 'admin'))) THEN
      RAISE EXCEPTION 'offers: an offer goes draft → live → ended; only the platform removes one'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- P3-06: an admin only removes an offer, with a reason (column grants are shared by every scope). local_date is
    -- generated after this trigger, so it isn't compared.
    IF current_user = 'moz_app' AND public.app_scope() = 'admin'
       AND ((to_jsonb(NEW) - admin_writable) IS DISTINCT FROM (to_jsonb(OLD) - admin_writable)
            OR NEW.status <> 'removed' OR OLD.status NOT IN ('live', 'ended') OR NEW.removed_at IS DISTINCT FROM now()
            OR NEW.removed_reason IS NULL OR char_length(btrim(NEW.removed_reason)) NOT BETWEEN 10 AND 300) THEN
      RAISE EXCEPTION 'offers: an admin only removes an offer, with a reason'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF current_user = 'moz_app' AND OLD.status IN ('ended', 'removed') AND NEW.status = OLD.status
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'offers: an ended or removed offer can''t be changed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'live' AND NEW.status IN ('live', 'ended') THEN
      IF NEW.audience <> OLD.audience OR NEW.audience_segment IS DISTINCT FROM OLD.audience_segment THEN
        RAISE EXCEPTION 'offers: a published offer''s audience is fixed' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.age_restricted AND NOT NEW.age_restricted THEN
        RAISE EXCEPTION 'offers: a published offer''s 18+ flag only turns on' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.claims_per_customer < OLD.claims_per_customer THEN
        RAISE EXCEPTION 'offers: a published offer''s claims per customer only rise' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.starts_at <> OLD.starts_at AND (OLD.kind = 'daily_drop' OR OLD.starts_at <= now()) THEN
        RAISE EXCEPTION 'offers: a started offer''s start is fixed' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  -- Nested, never one AND: a reused plan checks the uploads grant even when the first half is false, and the claim
  -- count's definer (moz_rls) has no right to read these columns.
  IF NEW.banner_upload_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.banner_upload_id IS DISTINCT FROM OLD.banner_upload_id OR (NEW.status <> OLD.status AND NEW.status <> 'removed')) THEN
    IF NOT EXISTS (
         SELECT 1 FROM public.uploads u
         WHERE u.id = NEW.banner_upload_id AND u.shop_id = NEW.shop_id AND u.purpose::text = 'offer_banner'
           AND u.status = 'ready' AND u.released_at IS NULL) THEN
      RAISE EXCEPTION 'offers: the banner must be this shop''s ready offer banner' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
