-- P2-03: the Customers page (PRODUCT §14): directory, segments, profile, notes, logged phone reveal and the owner's
-- CSV export. The security design check of 29 Nov (binding, in the P2-03 brief) sets the walls:
-- * Reads go through SECURITY DEFINER functions owned by NOLOGIN roles: the shop comes from the session scope, a live
--   app_shop_role() check runs inside, sizes are re-checked (raise), and every statement is static SQL.
--   moz_rls (owner of the directory functions) gains column grants on memberships, point_requests, receipts,
--   ledger_entries and loyalty_programs, and `erased_at` of customer_profiles; never a phone column.
-- * Phone material is read only by the new NOLOGIN moz_rls_phone, owner of the phone search and the reveal; its
--   grants are pinned in tests/integration/customers.test.ts. A reveal writes its log row in the same transaction.
-- * member_notes, phone_reveals and customer_exports name their member or requester through a composite foreign
--   key onto an existing unique key ((user_id, shop_id) of memberships, (shop_id, user_id) of shop_staff), so a row
--   can't point into another shop (DECISIONS 29 Nov: no new index on memberships is needed for it).
-- * Indexes on existing tables (name trigram, erased members, one keyset index per sort) are built CONCURRENTLY
--   (drizzle/concurrent/0040_…); pg_trgm comes first. Name is not a sort (DECISIONS 29 Nov): search finds names.
-- contract: none needed (new tables, functions, policies and two new nullable or defaulted columns; nothing removed).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TYPE "public"."customer_export_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "customer_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" "customer_export_status" DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"row_count" integer,
	"file_key" text,
	"failure" text,
	"downloaded_at" timestamp with time zone,
	"swept_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_exports_row_count" CHECK ("customer_exports"."row_count" IS NULL OR "customer_exports"."row_count" >= 0),
	CONSTRAINT "customer_exports_failure_code" CHECK ("customer_exports"."failure" IS NULL OR "customer_exports"."failure" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "customer_exports_shape" CHECK (CASE "customer_exports"."status"
        WHEN 'pending' THEN "customer_exports"."finished_at" IS NULL AND "customer_exports"."file_key" IS NULL AND "customer_exports"."failure" IS NULL
        WHEN 'ready' THEN "customer_exports"."finished_at" IS NOT NULL AND "customer_exports"."row_count" IS NOT NULL AND "customer_exports"."failure" IS NULL
          AND ("customer_exports"."file_key" IS NULL) = ("customer_exports"."swept_at" IS NOT NULL)
        ELSE "customer_exports"."finished_at" IS NOT NULL AND "customer_exports"."failure" IS NOT NULL AND "customer_exports"."file_key" IS NULL END)
);
--> statement-breakpoint
CREATE TABLE "member_notes" (
	"shop_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_notes_shop_id_member_user_id_pk" PRIMARY KEY("shop_id","member_user_id"),
	CONSTRAINT "member_notes_body_length" CHECK (char_length("member_notes"."body") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "phone_reveals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"revealed_by" uuid NOT NULL,
	"revealed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shop_staff" ADD COLUMN "can_reveal_phone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_exports" ADD CONSTRAINT "customer_exports_requester_fk" FOREIGN KEY ("shop_id","requested_by") REFERENCES "public"."shop_staff"("shop_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_notes" ADD CONSTRAINT "member_notes_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_notes" ADD CONSTRAINT "member_notes_membership_fk" FOREIGN KEY ("member_user_id","shop_id") REFERENCES "public"."memberships"("user_id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_reveals" ADD CONSTRAINT "phone_reveals_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_reveals" ADD CONSTRAINT "phone_reveals_membership_fk" FOREIGN KEY ("member_user_id","shop_id") REFERENCES "public"."memberships"("user_id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_exports_one_open_uq" ON "customer_exports" USING btree ("shop_id") WHERE "customer_exports"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "customer_exports_shop_requested_idx" ON "customer_exports" USING btree ("shop_id","requested_at");--> statement-breakpoint
CREATE INDEX "customer_exports_requested_by_idx" ON "customer_exports" USING btree ("requested_by","shop_id");--> statement-breakpoint
CREATE INDEX "customer_exports_sweep_idx" ON "customer_exports" USING btree ("finished_at") WHERE "customer_exports"."file_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "member_notes_member_user_id_idx" ON "member_notes" USING btree ("member_user_id","shop_id");--> statement-breakpoint
CREATE INDEX "phone_reveals_shop_revealed_idx" ON "phone_reveals" USING btree ("shop_id","revealed_at");--> statement-breakpoint
CREATE INDEX "phone_reveals_member_user_id_idx" ON "phone_reveals" USING btree ("member_user_id","shop_id");--> statement-breakpoint
-- ── 1. moz_rls_phone: NOLOGIN owner of the phone search and the reveal (like moz_forfeit, 0031). Only the migrator
--    is a member; the boot check refuses to start while it can log in (src/server/boot.ts).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_rls_phone') THEN
    CREATE ROLE moz_rls_phone NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_rls_phone TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_rls_phone;--> statement-breakpoint
GRANT SELECT (user_id, phone_enc, phone_key_id, phone_hash, erased_at) ON customer_profiles TO moz_rls_phone;--> statement-breakpoint
GRANT SELECT (id, user_id, shop_id, left_at) ON memberships TO moz_rls_phone;--> statement-breakpoint
GRANT SELECT (shop_id, user_id, role, active, can_reveal_phone) ON shop_staff TO moz_rls_phone;--> statement-breakpoint
CREATE POLICY customer_profiles_rls_phone ON customer_profiles AS PERMISSIVE FOR SELECT TO moz_rls_phone
  USING (true);--> statement-breakpoint
CREATE POLICY memberships_rls_phone ON memberships AS PERMISSIVE FOR SELECT TO moz_rls_phone USING (true);--> statement-breakpoint
CREATE POLICY shop_staff_rls_phone ON shop_staff AS PERMISSIVE FOR SELECT TO moz_rls_phone USING (true);--> statement-breakpoint

-- ── 2. moz_rls reads what the directory shows (no phone column; customer_profiles stays at four columns).
GRANT SELECT (erased_at) ON customer_profiles TO moz_rls;--> statement-breakpoint
GRANT SELECT (id, joined_at, purchase_count, last_visit_at, progress_gold, ingots_completed, tier, ingot_started_at,
  marketing_opt_in) ON memberships TO moz_rls;--> statement-breakpoint
GRANT SELECT (id, membership_id, shop_id, status, amount_pence, decided_at) ON point_requests TO moz_rls;--> statement-breakpoint
GRANT SELECT (id, request_id) ON receipts TO moz_rls;--> statement-breakpoint
GRANT SELECT (receipt_id, type, shop_id) ON ledger_entries TO moz_rls;--> statement-breakpoint
GRANT SELECT (shop_id, version, active_from, ingot_size) ON loyalty_programs TO moz_rls;--> statement-breakpoint
CREATE POLICY point_requests_rls_customers ON point_requests AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY receipts_rls_customers ON receipts AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY ledger_entries_rls_customers ON ledger_entries AS PERMISSIVE FOR SELECT TO moz_rls USING (true);--> statement-breakpoint
CREATE POLICY loyalty_programs_rls_customers ON loyalty_programs AS PERMISSIVE FOR SELECT TO moz_rls
  USING (true);--> statement-breakpoint

-- ── 3. member_notes: one note per member, the shop's active team reads and writes it (owner and staff alike);
--    every write names the caller.
REVOKE ALL ON member_notes FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON member_notes FROM moz_app, moz_worker;--> statement-breakpoint
ALTER TABLE member_notes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE member_notes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY member_notes_team ON member_notes AS PERMISSIVE FOR ALL TO moz_app
  USING ((SELECT app_in_shop()) AND shop_id = (SELECT app_shop_id()))
  WITH CHECK ((SELECT app_in_shop()) AND shop_id = (SELECT app_shop_id())
              AND updated_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE TRIGGER member_notes_set_updated_at BEFORE UPDATE ON member_notes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── 4. phone_reveals: append-only; only the reveal definer (moz_rls_phone) inserts, with the database's time.
--    No web role reads it (the admin audit view reads it through the worker role later).
REVOKE ALL ON phone_reveals FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON phone_reveals FROM moz_worker;--> statement-breakpoint
ALTER TABLE phone_reveals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE phone_reveals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT INSERT (id, shop_id, member_user_id, revealed_by) ON phone_reveals TO moz_rls_phone;--> statement-breakpoint
CREATE POLICY phone_reveals_definer_insert ON phone_reveals AS PERMISSIVE FOR INSERT TO moz_rls_phone
  WITH CHECK (revealed_by = (SELECT app_user_id()) AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.phone_reveals_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'phone_reveals is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.phone_reveals_append_only() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER phone_reveals_no_update BEFORE UPDATE ON phone_reveals
  FOR EACH ROW EXECUTE FUNCTION public.phone_reveals_append_only();--> statement-breakpoint
CREATE TRIGGER phone_reveals_no_truncate BEFORE TRUNCATE ON phone_reveals
  FOR EACH STATEMENT EXECUTE FUNCTION public.phone_reveals_append_only();--> statement-breakpoint

-- ── 5. customer_exports: the shop's owners read their shop's exports, insert a pending one in their own name,
--    and stamp a download. The worker (bypasses RLS) runs the job, finishes it and sweeps the file.
REVOKE ALL ON customer_exports FROM PUBLIC, moz_auth;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON customer_exports FROM moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON customer_exports FROM moz_worker;--> statement-breakpoint
ALTER TABLE customer_exports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE customer_exports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY customer_exports_owner_read ON customer_exports AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE POLICY customer_exports_owner_insert ON customer_exports AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id())
              AND requested_by = (SELECT app_user_id()));--> statement-breakpoint
CREATE POLICY customer_exports_owner_download ON customer_exports AS PERMISSIVE FOR UPDATE TO moz_app
  USING ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()))
  WITH CHECK ((SELECT app_shop_role()) = 'owner' AND shop_id = (SELECT app_shop_id()));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.customer_exports_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.requested_at <> now() OR NEW.finished_at IS NOT NULL
       OR NEW.row_count IS NOT NULL OR NEW.file_key IS NOT NULL OR NEW.failure IS NOT NULL
       OR NEW.downloaded_at IS NOT NULL OR NEW.swept_at IS NOT NULL
       OR NEW.created_at <> now() OR NEW.updated_at <> now() THEN
      RAISE EXCEPTION 'customer_exports: a request may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- The owner's download stamps downloaded_at on a ready file, and nothing else.
  IF OLD.status = 'ready' AND OLD.file_key IS NOT NULL AND NEW.downloaded_at = now()
     AND (to_jsonb(NEW) - ARRAY['downloaded_at', 'updated_at'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['downloaded_at', 'updated_at']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'customer_exports: the team may only stamp the download of a ready export'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.customer_exports_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_exports_guard BEFORE INSERT OR UPDATE ON customer_exports
  FOR EACH ROW EXECUTE FUNCTION public.customer_exports_guard();--> statement-breakpoint
CREATE TRIGGER customer_exports_set_updated_at BEFORE UPDATE ON customer_exports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint


-- ── 6. Internal helpers of the directory (the shop is their parameter, so only moz_rls, the definers' owner, may
--    run them; REVOKE from PUBLIC). Times are fixed lengths (720 h, 2160 h), never calendar arithmetic in the
--    session's time zone.
-- The ingot size of a member's current ingot is that of the programme version active when it started (the highest
-- version whose active_from <= coalesce(ingot_started_at, joined_at); before any, the first version), as the
-- engine's versionActiveAt. As arrays: sizes[width_bucket(t, breaks) + 1], so no per-row subquery.
CREATE OR REPLACE FUNCTION public.shop_ingot_steps(p_shop uuid)
RETURNS TABLE (breaks timestamptz[], sizes integer[])
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT array_agg(s.at ORDER BY s.at),
         ARRAY[(SELECT g.ingot_size FROM public.loyalty_programs g WHERE g.shop_id = p_shop
                ORDER BY g.version LIMIT 1)] || array_agg(s.size ORDER BY s.at)
  FROM (SELECT DISTINCT g.active_from AS at,
               (SELECT g2.ingot_size FROM public.loyalty_programs g2
                WHERE g2.shop_id = p_shop AND g2.active_from <= g.active_from
                ORDER BY g2.version DESC LIMIT 1) AS size
        FROM public.loyalty_programs g WHERE g.shop_id = p_shop) s
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_ingot_steps(uuid) FROM PUBLIC;--> statement-breakpoint

-- Top 10% by spend (rolling 90 days): the shop's active members with approved, unreversed spend > 0 in the 2,160
-- hours up to p_now, ranked by that spend (ties: membership id), the first ceil(10%) of them. Gross spend minus the
-- reversed requests' amounts (a receipt has at most one reversal, ledger_entries_one_reversal_uq), and left or
-- erased members as a small set: no per-request probe (250 ms → see tests/scale/customers.scale.test.ts).
CREATE OR REPLACE FUNCTION public.shop_top_spenders(p_shop uuid, p_now timestamptz)
RETURNS TABLE (membership_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  RETURN QUERY
    WITH gross AS (
      SELECT r.membership_id AS id, sum(r.amount_pence) AS pence
      FROM public.point_requests r
      WHERE r.shop_id = p_shop AND r.status = 'approved' AND r.amount_pence IS NOT NULL
        AND r.decided_at > p_now - interval '2160 hours' AND r.decided_at <= p_now
      GROUP BY r.membership_id
    ), reversed AS (
      SELECT r.membership_id AS id, sum(r.amount_pence) AS pence
      FROM public.ledger_entries l
      JOIN public.receipts rc ON rc.id = l.receipt_id
      JOIN public.point_requests r ON r.id = rc.request_id
      WHERE l.shop_id = p_shop AND l.type = 'reversal'
        AND r.status = 'approved' AND r.amount_pence IS NOT NULL
        AND r.decided_at > p_now - interval '2160 hours' AND r.decided_at <= p_now
      GROUP BY r.membership_id
    ), gone AS (
      SELECT m.id FROM public.memberships m WHERE m.shop_id = p_shop AND m.left_at IS NOT NULL
      UNION
      SELECT m.id FROM public.customer_profiles e
      JOIN public.memberships m ON m.user_id = e.user_id AND m.shop_id = p_shop
      WHERE e.erased_at IS NOT NULL
    ), ranked AS (
      SELECT g.id, row_number() OVER (ORDER BY g.pence - coalesce(v.pence, 0) DESC, g.id) AS rn,
             count(*) OVER () AS n
      FROM gross g
      LEFT JOIN reversed v ON v.id = g.id
      WHERE g.pence - coalesce(v.pence, 0) > 0
        AND NOT EXISTS (SELECT 1 FROM gone WHERE gone.id = g.id)
    )
    SELECT ranked.id FROM ranked WHERE ranked.rn <= ceil(ranked.n / 10.0);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_top_spenders(uuid, timestamptz) FROM PUBLIC;--> statement-breakpoint

-- The shop's members filtered by segment, search and id list (SQL, no SET clause, so the planner inlines it into
-- the caller's statement and walks the sort's index). Segments (boundaries included):
--   lapsed = active and coalesce(last_visit_at, joined_at) <= p_now - 720 h;
--   close  = active and progress_gold * 4 >= ingot_size * 3;
--   top    = p_top (shop_top_spenders);
--   new    = active and joined_at >= p_month_start (the London month start, from the app's londonMonthStart).
-- Active = not left and not erased. Left and erased members appear in `all` only; a search never matches an erased
-- member (name ILIKE with the app's escaped pattern, `ESCAPE '\'`, or the member ID exactly).
CREATE OR REPLACE FUNCTION public.shop_customer_rows(
  p_shop uuid, p_now timestamptz, p_month_start timestamptz, p_segment text, p_only uuid[], p_top uuid[],
  p_breaks timestamptz[], p_sizes integer[], p_name_pattern text, p_member_id text)
RETURNS TABLE (id uuid, recent_at timestamptz, joined_at timestamptz, purchase_count integer)
LANGUAGE sql STABLE AS $$
  SELECT m.id, coalesce(m.last_visit_at, m.joined_at), m.joined_at, m.purchase_count
  FROM public.memberships m
  WHERE m.shop_id = p_shop
    AND (p_only IS NULL OR m.id = ANY (p_only))
    AND (p_name_pattern IS NULL OR m.user_id IN (
          SELECT p.user_id FROM public.customer_profiles p
          WHERE p.erased_at IS NULL
            AND (p.full_name ILIKE p_name_pattern ESCAPE '\' OR p.member_id = p_member_id)))
    AND (p_segment = 'all' OR (m.left_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM public.customer_profiles e WHERE e.user_id = m.user_id AND e.erased_at IS NOT NULL)))
    AND CASE p_segment
          WHEN 'all' THEN true
          WHEN 'lapsed' THEN coalesce(m.last_visit_at, m.joined_at) <= p_now - interval '720 hours'
          WHEN 'close' THEN m.progress_gold * 4
            >= 3 * p_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), p_breaks) + 1]
          WHEN 'top' THEN m.id = ANY (p_top)
          ELSE m.joined_at >= p_month_start
        END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_customer_rows(uuid, timestamptz, timestamptz, text, uuid[], uuid[], timestamptz[], integer[], text, text) FROM PUBLIC;--> statement-breakpoint

-- ── 7. The Customers directory (table, search, segments, profile row). One static statement per sort, each a
--    keyset on its own index (drizzle/concurrent/0040_memberships_shop_*): recent = last visit (or joined) newest
--    first; joined = newest first; visits = most first; ties by membership id. `sort_num` is the row's keyset value
--    (micro-seconds since the epoch, or the visit count). The page's ≤ 50 rows then get their profile (an erased
--    member is "Former member": no name, no member ID), ingot size and spend (all approved requests whose receipt
--    has no reversal). Custom plans only (plan_cache_mode): a generic plan guesses ~100 members per shop and loops
--    over 50k profiles (290 ms on the 50k seed; tests/scale/customers.scale.test.ts).
CREATE OR REPLACE FUNCTION public.shop_customer_directory(
  p_now timestamptz, p_month_start timestamptz, p_segment text, p_sort text,
  p_name_pattern text, p_member_id text, p_only uuid[], p_after_num bigint, p_after_id uuid, p_limit integer)
RETURNS TABLE (membership_id uuid, member_user_id uuid, full_name text, member_id text, erased boolean,
  joined_at timestamptz, left_at timestamptz, visits integer, last_visit_at timestamptz, progress_gold integer,
  ingots_completed integer, tier text, ingot_size integer, marketing_opt_in boolean, total_spend_pence bigint,
  sort_num bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
  v_top uuid[];
  v_breaks timestamptz[];
  v_sizes integer[];
  v_after timestamptz;
  v_page uuid[];
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR public.app_shop_role() IS NULL THEN
    RAISE EXCEPTION 'shop_customer_directory: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now
     OR p_segment IS NULL OR p_segment NOT IN ('all', 'lapsed', 'close', 'top', 'new')
     OR p_sort IS NULL OR p_sort NOT IN ('recent', 'joined', 'visits')
     OR char_length(p_name_pattern) > 170
     OR (p_member_id IS NOT NULL AND p_member_id !~ '^[2-9A-HJKMNP-TV-Z]{6}$')
     OR (p_member_id IS NOT NULL AND p_name_pattern IS NULL)
     OR cardinality(p_only) > 10
     OR (p_after_num IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  IF p_segment = 'top' THEN
    v_top := ARRAY(SELECT t.membership_id FROM public.shop_top_spenders(v_shop, p_now) t);
  END IF;
  IF p_sort = 'recent' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, p_only, v_top, v_breaks,
                                                 v_sizes, p_name_pattern, p_member_id) r
      WHERE p_after_id IS NULL OR (r.recent_at, r.id) < (v_after, p_after_id)
      ORDER BY r.recent_at DESC, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSIF p_sort = 'joined' THEN
    IF p_after_num IS NOT NULL THEN
      v_after := timestamptz 'epoch' + p_after_num * interval '1 microsecond';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, p_only, v_top, v_breaks,
                                                 v_sizes, p_name_pattern, p_member_id) r
      WHERE p_after_id IS NULL OR (r.joined_at, r.id) < (v_after, p_after_id)
      ORDER BY r.joined_at DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  ELSE
    IF p_after_num IS NOT NULL AND p_after_num NOT BETWEEN 0 AND 2147483647 THEN
      RAISE EXCEPTION 'shop_customer_directory: invalid arguments' USING ERRCODE = '22023';
    END IF;
    v_page := ARRAY(
      SELECT r.id FROM public.shop_customer_rows(v_shop, p_now, p_month_start, p_segment, p_only, v_top, v_breaks,
                                                 v_sizes, p_name_pattern, p_member_id) r
      WHERE p_after_id IS NULL OR (r.purchase_count, r.id) < (p_after_num::integer, p_after_id)
      ORDER BY r.purchase_count DESC NULLS LAST, r.id DESC NULLS LAST
      LIMIT p_limit);
  END IF;
  RETURN QUERY
    SELECT m.id, m.user_id,
           CASE WHEN p.erased_at IS NULL THEN p.full_name END,
           CASE WHEN p.erased_at IS NULL THEN p.member_id END,
           p.erased_at IS NOT NULL, m.joined_at, m.left_at, m.purchase_count, m.last_visit_at, m.progress_gold,
           m.ingots_completed, m.tier::text,
           v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1],
           m.marketing_opt_in,
           (SELECT coalesce(sum(r.amount_pence), 0)::bigint FROM public.point_requests r
            WHERE r.membership_id = m.id AND r.status = 'approved' AND r.amount_pence IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.receipts rc
                              JOIN public.ledger_entries l ON l.receipt_id = rc.id AND l.type = 'reversal'
                              WHERE rc.request_id = r.id)),
           CASE p_sort
             WHEN 'recent' THEN (extract(epoch FROM coalesce(m.last_visit_at, m.joined_at)) * 1000000)::bigint
             WHEN 'joined' THEN (extract(epoch FROM m.joined_at) * 1000000)::bigint
             ELSE m.purchase_count::bigint
           END
    FROM unnest(v_page) WITH ORDINALITY AS pg(id, ord)
    JOIN public.memberships m ON m.id = pg.id
    JOIN public.customer_profiles p ON p.user_id = m.user_id
    ORDER BY pg.ord;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_customer_directory(timestamptz, timestamptz, text, text, text, text, uuid[], bigint, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_customer_directory(timestamptz, timestamptz, text, text, text, text, uuid[], bigint, uuid, integer) TO moz_app;--> statement-breakpoint

-- ── 8. Segment counts for the tabs (the same rules as shop_customer_rows, one pass over the shop's members).
CREATE OR REPLACE FUNCTION public.shop_customer_segment_counts(p_now timestamptz, p_month_start timestamptz)
RETURNS TABLE (all_members bigint, lapsed bigint, close_to_reward bigint, top_spenders bigint,
  new_this_month bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
  v_breaks timestamptz[];
  v_sizes integer[];
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR public.app_shop_role() IS NULL THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR p_month_start IS NULL OR p_month_start > p_now THEN
    RAISE EXCEPTION 'shop_customer_segment_counts: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT s.breaks, s.sizes INTO v_breaks, v_sizes FROM public.shop_ingot_steps(v_shop) s;
  RETURN QUERY
    WITH base AS (
      -- Erased members through a hash anti-join on the tiny partial index (one probe per row, not a subplan).
      SELECT m.left_at IS NULL AND e.user_id IS NULL AS active,
             coalesce(m.last_visit_at, m.joined_at) AS recent_at, m.joined_at, m.progress_gold,
             v_sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), v_breaks) + 1] AS ingot_size
      FROM public.memberships m
      LEFT JOIN public.customer_profiles e ON e.user_id = m.user_id AND e.erased_at IS NOT NULL
      WHERE m.shop_id = v_shop
    )
    SELECT count(*),
           count(*) FILTER (WHERE b.active AND b.recent_at <= p_now - interval '720 hours'),
           count(*) FILTER (WHERE b.active AND b.progress_gold * 4 >= 3 * b.ingot_size),
           (SELECT count(*) FROM public.shop_top_spenders(v_shop, p_now)),
           count(*) FILTER (WHERE b.active AND b.joined_at >= p_month_start)
    FROM base b;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) TO moz_app;--> statement-breakpoint

GRANT CREATE ON SCHEMA public TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_ingot_steps(uuid) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_top_spenders(uuid, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_customer_rows(uuid, timestamptz, timestamptz, text, uuid[], uuid[], timestamptz[], integer[], text, text) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_customer_directory(timestamptz, timestamptz, text, text, text, text, uuid[], bigint, uuid, integer) OWNER TO moz_rls;--> statement-breakpoint
ALTER FUNCTION public.shop_customer_segment_counts(timestamptz, timestamptz) OWNER TO moz_rls;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls;--> statement-breakpoint
-- ── 9. Phone search: the active members of the caller's shop whose blind index equals p_hash (the app computes
--    the HMAC of the exact normalised number; equality only, never a prefix or plaintext match). At most 10.
CREATE OR REPLACE FUNCTION public.shop_members_by_phone_hash(p_hash text)
RETURNS TABLE (membership_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT EXISTS (
       SELECT 1 FROM public.shop_staff s
       WHERE s.user_id = public.app_user_id() AND s.shop_id = v_shop AND s.active) THEN
    RAISE EXCEPTION 'shop_members_by_phone_hash: not on this shop''s team' USING ERRCODE = '42501';
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'shop_members_by_phone_hash: not a blind index' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT m.id
    FROM public.customer_profiles p
    JOIN public.memberships m ON m.user_id = p.user_id AND m.shop_id = v_shop AND m.left_at IS NULL
    WHERE p.phone_hash = p_hash AND p.erased_at IS NULL
    ORDER BY m.id
    LIMIT 10;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.shop_members_by_phone_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_members_by_phone_hash(text) TO moz_app;--> statement-breakpoint

-- ── 10. Phone reveal: the shop's owner, or active staff with can_reveal_phone; an active (not left, not erased)
--    member of the caller's shop. Writes the reveal log row (who, whom, when) in the caller's transaction and
--    hands back the sealed number for the app to open. No row = NOT_FOUND (nothing logged, nothing revealed).
CREATE OR REPLACE FUNCTION public.reveal_member_phone(p_reveal_id uuid, p_membership_id uuid)
RETURNS TABLE (member_user_id uuid, phone_enc text, phone_key_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_shop uuid := public.app_shop_id();
  v_me uuid := public.app_user_id();
  v_user uuid;
  v_enc text;
  v_key text;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT EXISTS (
       SELECT 1 FROM public.shop_staff s
       WHERE s.user_id = v_me AND s.shop_id = v_shop AND s.active
         AND (s.role = 'owner' OR s.can_reveal_phone)) THEN
    RAISE EXCEPTION 'reveal_member_phone: no permission to reveal phone numbers' USING ERRCODE = '42501';
  END IF;
  IF p_reveal_id IS NULL OR p_membership_id IS NULL THEN
    RAISE EXCEPTION 'reveal_member_phone: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT m.user_id, p.phone_enc, p.phone_key_id INTO v_user, v_enc, v_key
  FROM public.memberships m
  JOIN public.customer_profiles p ON p.user_id = m.user_id AND p.erased_at IS NULL
  WHERE m.id = p_membership_id AND m.shop_id = v_shop AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO public.phone_reveals (id, shop_id, member_user_id, revealed_by)
  VALUES (p_reveal_id, v_shop, v_user, v_me);
  RETURN QUERY SELECT v_user, v_enc, v_key;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reveal_member_phone(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.reveal_member_phone(uuid, uuid) TO moz_app;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_rls_phone;--> statement-breakpoint
ALTER FUNCTION public.shop_members_by_phone_hash(text) OWNER TO moz_rls_phone;--> statement-breakpoint
ALTER FUNCTION public.reveal_member_phone(uuid, uuid) OWNER TO moz_rls_phone;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_rls_phone;--> statement-breakpoint

-- ── 11. customer_profiles guard (0020) + erased_at: a customer can't create a profile already erased (an UPDATE of
--    it was refused already: it isn't customer-writable). Only P2-13's erasure (worker) sets it.
CREATE OR REPLACE FUNCTION public.customer_profiles_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  -- What a customer may change on their own profile, plus the column the DB maintains itself. Everything else
  -- is protected by default, so a new column is too (tests/integration/profile-guard.test.ts classifies them).
  customer_writable CONSTANT text[] := ARRAY['full_name', 'phone_enc', 'phone_key_id', 'phone_hash',
    'birthday_day', 'birthday_month', 'sound_on', 'reduce_motion', 'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.member_id IS DISTINCT FROM OLD.member_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.age_declared_at IS NOT NULL AND NEW.age_declared_at IS DISTINCT FROM OLD.age_declared_at)) THEN
    RAISE EXCEPTION 'customer_profiles: user_id, member_id, created_at and age_declared_at never change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  -- Only the web role is limited further; the worker (erasure) and migrations are not.
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_adult_confirmed OR NEW.adult_confirmed_at IS NOT NULL OR NEW.erased_at IS NOT NULL
       OR NEW.age_declared_at IS DISTINCT FROM now()
       OR NEW.created_at <> now() OR NEW.updated_at <> now() THEN
      RAISE EXCEPTION 'customer_profiles: a customer may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - customer_writable) IS DISTINCT FROM (to_jsonb(OLD) - customer_writable) THEN
    RAISE EXCEPTION 'customer_profiles: a customer may change only their name, phone, birthday and preferences'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
