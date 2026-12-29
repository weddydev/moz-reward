-- IC-2 (docs/plans/countries.md, step B): three Featured places per shop country instead of three in all.
-- 0091's featured_slots_guard() word for word but for its `peak` query, which now counts only the slots of shops in the
-- booked shop's country. shops.country is set at approval and the shop's team can't change it (0145), so a slot stays in
-- its country. Still invoker rights and the same search_path; CREATE OR REPLACE keeps the owner and the grants. The
-- writers (admin owner and finance) read every shop (shops_admin_read), so the join leaves no slot uncounted.
-- Expand only: no table, column or row changes, and the running release still counts three in all before it writes.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.featured_slots_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  peak integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NOT NULL OR NEW.amount_pence IS NOT NULL OR NEW.payment_recorded_at IS NOT NULL THEN
      RAISE EXCEPTION 'featured_slots: a new slot is booked, not cancelled, with no payment yet'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.shop_id <> OLD.shop_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'featured_slots: a slot''s shop, request and creation time never change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.cancelled_at IS NOT NULL
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'featured_slots: a cancelled slot does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.amount_pence IS NOT NULL
       AND (NEW.amount_pence, NEW.payment_method, NEW.payment_reference, NEW.paid_on, NEW.payment_recorded_at)
           IS DISTINCT FROM
           (OLD.amount_pence, OLD.payment_method, OLD.payment_reference, OLD.paid_on, OLD.payment_recorded_at) THEN
      RAISE EXCEPTION 'featured_slots: a recorded payment does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.starts_at, NEW.ends_at) IS NOT DISTINCT FROM (OLD.starts_at, OLD.ends_at) THEN
      RETURN NEW; -- cancelling, a payment or nothing: never adds an overlap
    END IF;
    IF OLD.ends_at <= now() OR (OLD.starts_at <= now() AND NEW.starts_at <> OLD.starts_at) THEN
      RAISE EXCEPTION 'featured_slots: an ended slot does not move, a running one keeps its start'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.cancelled_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Bookers queue here; each statement below then sees every earlier booker's committed slot. Only under READ
  -- COMMITTED: a REPEATABLE READ snapshot taken before the lock would miss that commit.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'featured_slots: book or move a slot in a READ COMMITTED transaction'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('featured_slots', 0));

  IF NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id
                 AND s.status IN ('active', 'expiring', 'grace')) THEN
    RAISE EXCEPTION 'featured_slots: only an active shop can be featured'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_shop_state';
  END IF;
  IF EXISTS (SELECT 1 FROM public.featured_slots f
             WHERE f.shop_id = NEW.shop_id AND f.id <> NEW.id AND f.cancelled_at IS NULL
               AND f.starts_at < NEW.ends_at AND f.ends_at > NEW.starts_at) THEN
    RAISE EXCEPTION 'featured_slots: a shop holds one slot at a time'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_shop_overlap';
  END IF;
  -- The count of other slots only rises at a start: count at NEW's start and at every other start inside NEW.
  -- Only slots of shops in the booked shop's country count (0162).
  SELECT coalesce(max(c.n), 0) INTO peak
    FROM (SELECT NEW.starts_at AS t
          UNION
          SELECT f.starts_at FROM public.featured_slots f JOIN public.shops s ON s.id = f.shop_id
           WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
             AND s.country = (SELECT b.country FROM public.shops b WHERE b.id = NEW.shop_id)
             AND f.starts_at > NEW.starts_at AND f.starts_at < NEW.ends_at) ts
    CROSS JOIN LATERAL (SELECT count(*) AS n
                          FROM public.featured_slots f JOIN public.shops s ON s.id = f.shop_id
                         WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
                           AND s.country = (SELECT b.country FROM public.shops b WHERE b.id = NEW.shop_id)
                           AND f.starts_at <= ts.t AND f.ends_at > ts.t) c;
  IF peak >= 3 THEN
    RAISE EXCEPTION 'featured_slots: at most 3 slots at any instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_max';
  END IF;
  RETURN NEW;
END;
$$;
