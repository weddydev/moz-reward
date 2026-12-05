-- P3-13 featured slots, admin (PRODUCT §10, §15, §16; COMPLIANCE §6; DECISIONS 5 Dec "P3-13"):
-- * featured_slots gets its admin writes: admin owner and finance read every slot, book one (INSERT) and move, cancel
--   or record its payment (UPDATE, column grants). No DELETE for anyone on the web: a cancelled slot keeps its payment.
-- * Payment columns, recorded by hand like a plan's: amount (pence), paid on, method and an optional reference, all
--   set together, once (the guard refuses a change after that). A request id makes a retried booking book once.
-- * featured_slots_guard (invoker rights; the writers are owner/finance, whose read policy sees every slot): every
--   insert, and every update that moves a slot's window, takes one transaction advisory lock and then, under READ
--   COMMITTED (each statement after the lock sees every earlier booker's commit), refuses a 4th slot at any instant
--   (featured_slots_max), a second slot of the same shop at the same time (featured_slots_shop_overlap) and a shop that
--   isn't active (stored status active, expiring or grace: featured_slots_shop_state; the service checks the effective
--   status, C-142). Touching ends share no instant: the end is exclusive.
-- * A slot's shop, request id and creation time never change; a cancelled or ended slot never changes; cancelling is
--   one-way.
-- * The web no longer reads slot rows as a visitor or customer (featured_slots_public_read goes): moz_app holds
--   table SELECT, so that policy would show a live slot's payment columns to anyone. The feed reads running slots
--   through offer_feed_featured() (moz_rls: id, shop, window, cancelled only). While a release still runs the old
--   feed query its Featured block is empty; nothing else changes.
-- * The new CHECKs are NOT VALID here (lint rule for an existing table); 0092 validates them (every existing row has
--   NULL in the new columns, so nothing can fail). The starts_at index is drizzle/concurrent/0091_featured_slots_starts_at_idx.sql.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "amount_pence" integer;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "payment_method" text;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "paid_on" date;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD COLUMN "payment_recorded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_request_id_key" UNIQUE("request_id");--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_payment_all" CHECK (("featured_slots"."amount_pence" IS NULL) = ("featured_slots"."paid_on" IS NULL) AND ("featured_slots"."amount_pence" IS NULL) = ("featured_slots"."payment_method" IS NULL) AND ("featured_slots"."amount_pence" IS NULL) = ("featured_slots"."payment_recorded_at" IS NULL) AND ("featured_slots"."payment_reference" IS NULL OR "featured_slots"."amount_pence" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_amount" CHECK ("featured_slots"."amount_pence" BETWEEN 1 AND 10000000) NOT VALID;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_method" CHECK ("featured_slots"."payment_method" IN ('bank_transfer', 'card', 'cash', 'other')) NOT VALID;--> statement-breakpoint
ALTER TABLE "featured_slots" ADD CONSTRAINT "featured_slots_reference_length" CHECK ("featured_slots"."payment_reference" IS NULL OR char_length("featured_slots"."payment_reference") BETWEEN 1 AND 80) NOT VALID;--> statement-breakpoint

-- ── admin writes: grants and policies (owner and finance) ───────────────────────────────────────────────────
GRANT INSERT (id, shop_id, starts_at, ends_at, request_id, created_at, updated_at) ON featured_slots TO moz_app;--> statement-breakpoint
GRANT UPDATE (starts_at, ends_at, cancelled_at, amount_pence, payment_method, payment_reference, paid_on,
  payment_recorded_at, updated_at) ON featured_slots TO moz_app;--> statement-breakpoint
CREATE POLICY featured_slots_admin_read ON featured_slots AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY featured_slots_admin_insert ON featured_slots AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint
CREATE POLICY featured_slots_admin_update ON featured_slots AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'finance'))
  WITH CHECK ((SELECT app_admin_role()) IN ('owner', 'finance'));--> statement-breakpoint

-- ── the guard ───────────────────────────────────────────────────────────────────────────────────────────────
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
  SELECT coalesce(max(c.n), 0) INTO peak
    FROM (SELECT NEW.starts_at AS t
          UNION
          SELECT f.starts_at FROM public.featured_slots f
           WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
             AND f.starts_at > NEW.starts_at AND f.starts_at < NEW.ends_at) ts
    CROSS JOIN LATERAL (SELECT count(*) AS n FROM public.featured_slots f
                         WHERE f.id <> NEW.id AND f.cancelled_at IS NULL
                           AND f.starts_at <= ts.t AND f.ends_at > ts.t) c;
  IF peak >= 3 THEN
    RAISE EXCEPTION 'featured_slots: at most 3 slots at any instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'featured_slots_max';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.featured_slots_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER featured_slots_guard BEFORE INSERT OR UPDATE ON featured_slots
  FOR EACH ROW EXECUTE FUNCTION public.featured_slots_guard();--> statement-breakpoint

-- ── the feed's read: running slots through a definer, never the payment columns ─────────────────────────────
DROP POLICY featured_slots_public_read ON featured_slots;--> statement-breakpoint
GRANT SELECT (id, shop_id, starts_at, ends_at, cancelled_at) ON featured_slots TO moz_rls;--> statement-breakpoint
CREATE POLICY featured_slots_rls_feed ON featured_slots AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE FUNCTION public.offer_feed_featured(p_at timestamptz, p_limit integer)
RETURNS TABLE (slot_id uuid, shop_id uuid, starts_at timestamptz, ends_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'offer_feed_featured: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_at IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'offer_feed_featured: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT f.id, f.shop_id, f.starts_at, f.ends_at
      FROM public.featured_slots f JOIN public.shops s ON s.id = f.shop_id
     WHERE f.cancelled_at IS NULL AND f.starts_at <= p_at AND f.ends_at > p_at
       AND s.status IN ('active', 'expiring', 'grace')
     ORDER BY f.starts_at, f.id
     LIMIT p_limit;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.offer_feed_featured(timestamptz, integer) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.offer_feed_featured(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.offer_feed_featured(timestamptz, integer) TO moz_app;
