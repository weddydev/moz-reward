-- P4-A close (12 Dec 2026; docs/phases/P4-A-close.md C1–C4, code review of P4-04):
-- * moderation_decide (CREATE OR REPLACE of 0129's): `warn` / `suspend` on a held (pending_review) listing answers
--   `held` and changes nothing (C3): approve or remove it first.
-- * moderation_appeal_decide (CREATE OR REPLACE of 0129's): a granted appeal restores a removed listing only while
--   the seller has fewer than 3 other live listings, under listing_admit's per-seller lock (C1); a lifted manual
--   suspension with 3+ active strikes left puts the automatic one back (C2).
-- * Backfill (C4): a listing held in pending_review with no open item (made before 0129's trigger) gets its item,
--   through a moz_moderation definer run here (kept, the migrator only, for its idempotency test). Private offer flags from before 0129 are not
--   queued: P3-06's Live offers tab shows each offer's flag count (DECISIONS 12 Dec "P4-A close").
-- * app_blocked_between (CREATE OR REPLACE of 0122's): answers only when one side is the caller (FOLLOWUPS P4-01 H1
--   L5): every policy and definer asks as the viewer, so a customer can no longer learn whether two others block
--   each other. listing_seller_open is unchanged (DECISIONS 12 Dec "P4-A close").
-- * moderation_own_actions (DROP + CREATE of 0129's, same owner and grants): one more column, `appeal_reason`, the
--   refusal's reason for a refused appeal (QA Q1: the refuse dialog tells the moderator the seller sees it). Old code
--   during the rolling deploy reads `SELECT *` and ignores the extra column.
-- contract: CREATE OR REPLACE keeps the three functions' signatures, return types, owners and grants; new outcome
-- 'held' is handled by the service in the same release.
SET lock_timeout = '5s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.moderation_decide(p_item uuid, p_action text, p_reason text, p_expected_version integer,
  p_action_id uuid)
RETURNS TABLE (outcome text, subject_user_id uuid, suspended boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := public.app_user_id();
  v_item public.moderation_items%ROWTYPE;
  v_listing_version integer;
  v_strike boolean;
  v_active integer;
  v_suspended boolean := false;
  v_listing_status text;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator') OR v_actor IS NULL THEN
    RAISE EXCEPTION 'moderation_decide: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_item IS NULL OR p_action_id IS NULL OR p_expected_version IS NULL
     OR p_action IS NULL OR p_action NOT IN ('approve', 'remove', 'warn', 'suspend', 'dismiss')
     OR (p_action IN ('remove', 'warn', 'suspend') AND p_reason IS NULL)
     OR (p_reason IS NOT NULL AND char_length(p_reason) NOT BETWEEN 3 AND 500) THEN
    RAISE EXCEPTION 'moderation_decide: invalid arguments' USING ERRCODE = '22023';
  END IF;
  -- The strike count below must see what a concurrent decision committed while this one waited on the lock.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'moderation_decide: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_item FROM public.moderation_items i WHERE i.id = p_item FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF v_item.status = 'decided' THEN
    RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF v_item.version <> p_expected_version THEN
    RETURN QUERY SELECT 'changed'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF NOT (p_action = ANY (CASE v_item.kind
        WHEN 'listing' THEN ARRAY['approve', 'remove', 'warn', 'suspend', 'dismiss']
        WHEN 'seller' THEN ARRAY['warn', 'suspend', 'dismiss']
        ELSE ARRAY['remove', 'dismiss'] END)) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.moderation_reports r WHERE r.item_id = p_item AND r.reporter_id = v_actor) THEN
    RETURN QUERY SELECT 'conflict'::text, NULL::uuid, false;
    RETURN;
  END IF;

  IF v_item.kind = 'listing' THEN
    SELECT l.version, l.status::text INTO v_listing_version, v_listing_status
      FROM public.listings l WHERE l.id = v_item.target_id FOR UPDATE;
    -- C3: a warning or suspension leaves a held listing held with no open item (nobody could approve it, and it
    -- counts towards the 3): the moderator approves or removes it first.
    IF p_action IN ('warn', 'suspend') AND v_listing_status = 'pending_review' THEN
      RETURN QUERY SELECT 'held'::text, NULL::uuid, false;
      RETURN;
    END IF;
    IF p_action = 'approve' THEN
      UPDATE public.listings l SET status = 'active', held_terms = NULL, updated_at = now()
       WHERE l.id = v_item.target_id AND l.status = 'pending_review';
    ELSIF p_action = 'remove' THEN
      -- C-212c: the text and photo ids as removed, kept after the listing's 30-day purge.
      INSERT INTO public.moderation_snapshots (listing_id, seller_id, title, description, photo_keys, reason, removed_at)
      SELECT l.id, l.seller_id, l.title, l.description,
             coalesce((SELECT pg_catalog.array_agg(p.upload_id::text ORDER BY p.position)
                         FROM public.listing_photos p WHERE p.listing_id = l.id), '{}'::text[]),
             p_reason, now()
        FROM public.listings l WHERE l.id = v_item.target_id AND l.status <> 'removed'
      ON CONFLICT (listing_id) DO NOTHING;
      UPDATE public.listings l SET status = 'removed', ended_at = coalesce(l.ended_at, now()), updated_at = now()
       WHERE l.id = v_item.target_id AND l.status <> 'removed';
    ELSIF p_action = 'dismiss' THEN
      -- A hold dismissed is an approval of the text: the listing goes live like an approval.
      UPDATE public.listings l SET status = 'active', held_terms = NULL, updated_at = now()
       WHERE l.id = v_item.target_id AND l.status = 'pending_review';
    END IF;
  ELSIF v_item.kind = 'feedback' AND p_action = 'remove' THEN
    UPDATE public.feedback f SET note = NULL WHERE f.id = v_item.target_id;
  END IF;

  INSERT INTO public.moderation_actions (id, item_id, actor_id, action, reason, sole_moderator, listing_version, created_at)
  VALUES (p_action_id, p_item, v_actor, p_action::public.moderation_action, p_reason, false, v_listing_version, now());

  v_strike := v_item.kind IN ('listing', 'seller') AND p_action IN ('remove', 'warn', 'suspend')
              AND v_item.subject_user_id IS NOT NULL;
  IF v_strike THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('strikes:' || v_item.subject_user_id::text, 0));
    INSERT INTO public.seller_strikes (id, user_id, action_id, created_at)
    VALUES (gen_random_uuid(), v_item.subject_user_id, p_action_id, now());
    IF p_action = 'suspend' THEN
      -- A manual suspension replaces an automatic one (it then lifts only by its own appeal, D2).
      INSERT INTO public.marketplace_suspensions AS s (user_id, action_id, automatic, suspended_at)
      VALUES (v_item.subject_user_id, p_action_id, false, now())
      ON CONFLICT (user_id) DO UPDATE SET action_id = excluded.action_id, automatic = false, suspended_at = now()
        WHERE s.automatic;
      v_suspended := true;
    ELSE
      SELECT count(*) INTO v_active FROM public.seller_strikes k
       WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL;
      IF v_active >= 3 AND NOT EXISTS (SELECT 1 FROM public.marketplace_suspensions s
                                        WHERE s.user_id = v_item.subject_user_id) THEN
        INSERT INTO public.marketplace_suspensions (user_id, action_id, automatic, suspended_at)
        VALUES (v_item.subject_user_id, p_action_id, true, now());
        v_suspended := true;
      END IF;
    END IF;
  END IF;

  UPDATE public.moderation_reports r
     SET status = CASE WHEN p_action IN ('remove', 'warn', 'suspend') THEN 'upheld' ELSE 'dismissed' END
                  ::public.moderation_report_status,
         decided_at = now()
   WHERE r.item_id = p_item AND r.status = 'open';
  UPDATE public.moderation_items i SET status = 'decided', decided_at = now() WHERE i.id = p_item;
  RETURN QUERY SELECT 'ok'::text, v_item.subject_user_id, v_suspended;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.moderation_appeal_decide(p_appeal uuid, p_grant boolean, p_reason text, p_action_id uuid)
RETURNS TABLE (outcome text, seller_id uuid, lifted boolean, restored boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := public.app_user_id();
  v_appeal public.moderation_appeals%ROWTYPE;
  v_orig public.moderation_actions%ROWTYPE;
  v_item public.moderation_items%ROWTYPE;
  v_sole boolean := false;
  v_lifted boolean := false;
  v_restored boolean := false;
  v_rows integer;
  v_seller uuid;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator') OR v_actor IS NULL THEN
    RAISE EXCEPTION 'moderation_appeal_decide: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_appeal IS NULL OR p_grant IS NULL OR p_action_id IS NULL
     OR (NOT p_grant AND p_reason IS NULL)
     OR (p_reason IS NOT NULL AND char_length(p_reason) NOT BETWEEN 3 AND 500) THEN
    RAISE EXCEPTION 'moderation_appeal_decide: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'moderation_appeal_decide: needs READ COMMITTED' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_appeal FROM public.moderation_appeals a WHERE a.id = p_appeal FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, false, false;
    RETURN;
  END IF;
  IF v_appeal.status <> 'open' THEN
    RETURN QUERY SELECT 'already_decided'::text, NULL::uuid, false, false;
    RETURN;
  END IF;
  SELECT * INTO v_orig FROM public.moderation_actions a WHERE a.id = v_appeal.action_id;
  SELECT * INTO v_item FROM public.moderation_items i WHERE i.id = v_orig.item_id;
  IF v_orig.actor_id = v_actor THEN
    IF EXISTS (SELECT 1 FROM public.admin_members m
                WHERE m.active AND m.role::text IN ('owner', 'moderator') AND m.user_id <> v_actor) THEN
      RETURN QUERY SELECT 'conflict'::text, NULL::uuid, false, false;
      RETURN;
    END IF;
    v_sole := true;
  END IF;
  IF p_grant AND v_item.subject_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('strikes:' || v_item.subject_user_id::text, 0));
    UPDATE public.seller_strikes k SET revoked_at = now(), revoked_by = v_actor
     WHERE k.action_id = v_orig.id AND k.revoked_at IS NULL;
    IF v_orig.action = 'suspend' THEN
      DELETE FROM public.marketplace_suspensions s
       WHERE s.user_id = v_item.subject_user_id AND s.action_id = v_orig.id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_lifted := v_rows > 0;
    END IF;
    DELETE FROM public.marketplace_suspensions s
     WHERE s.user_id = v_item.subject_user_id AND s.automatic
       AND (SELECT count(*) FROM public.seller_strikes k
             WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL) < 3;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_lifted := v_lifted OR v_rows > 0;
    -- C2: a manual suspension that had replaced an automatic one is lifted, but 3 or more strikes are still active:
    -- the automatic suspension comes back (under the latest active strike's action), so nothing was lifted.
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = v_item.subject_user_id)
       AND (SELECT count(*) FROM public.seller_strikes k
             WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL) >= 3 THEN
      INSERT INTO public.marketplace_suspensions (user_id, action_id, automatic, suspended_at)
      SELECT v_item.subject_user_id, k.action_id, true, now()
        FROM public.seller_strikes k
       WHERE k.user_id = v_item.subject_user_id AND k.revoked_at IS NULL
       ORDER BY k.created_at DESC, k.id DESC
       LIMIT 1;
      v_lifted := false;
    END IF;
  END IF;
  IF p_grant AND v_orig.action = 'remove' AND v_item.kind = 'listing' THEN
    -- C1: restored only while the seller has fewer than 3 other live listings (listing_admit's rule and lock; this
    -- definer's update skips listings_guard). At the limit the strike is still revoked and the listing stays down.
    -- The lock key is the listing's own seller (the item's subject is NULL after an erasure, and a NULL key takes no
    -- lock: re-review L1). Lock order here: strikes:, then listings:, then the listing row. moderation_decide takes
    -- the listing row before strikes:, which can't meet this path: a removed listing never gets an open item
    -- (moderation_report answers `gone`); keep it so (re-review L2).
    SELECT l.seller_id INTO v_seller FROM public.listings l WHERE l.id = v_item.target_id;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('listings:' || v_seller::text, 0));
    -- held_terms go as on an approval, so the seller's next edit isn't sent back to review for the old text (L3).
    UPDATE public.listings l SET status = 'active', ended_at = NULL, held_terms = NULL, updated_at = now()
     WHERE l.id = v_item.target_id AND l.status = 'removed' AND l.expires_at > now()
       AND (SELECT count(*) FROM public.listings o
             WHERE o.seller_id = l.seller_id AND o.id <> l.id
               AND o.status IN ('pending_review', 'active') AND o.expires_at > now()) < 3;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_restored := v_rows > 0;
  END IF;
  INSERT INTO public.moderation_actions (id, item_id, actor_id, action, reason, sole_moderator, created_at)
  VALUES (p_action_id, v_orig.item_id, v_actor,
          (CASE WHEN p_grant THEN 'appeal_grant' ELSE 'appeal_deny' END)::public.moderation_action,
          p_reason, v_sole, now());
  UPDATE public.moderation_appeals a
     SET status = (CASE WHEN p_grant THEN 'granted' ELSE 'denied' END)::public.moderation_appeal_status,
         decided_at = now()
   WHERE a.id = p_appeal;
  RETURN QUERY SELECT 'ok'::text, v_appeal.seller_id, v_lifted, v_restored;
END;
$$;--> statement-breakpoint

-- C4: held listings from before 0129's trigger get their open item (idempotent: a second run adds nothing). The
-- migrator only (EXECUTE revoked from PUBLIC; moz_owner holds moz_moderation).
CREATE FUNCTION public.moderation_backfill_held_listings() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO public.moderation_items (id, kind, target_id, subject_user_id, source, matched_terms, opened_at, sla_due_at)
  SELECT gen_random_uuid(), 'listing', l.id, l.seller_id,
         CASE WHEN l.held_terms IS NOT NULL THEN 'keyword' ELSE 'new_seller' END::public.moderation_source,
         coalesce(l.held_terms, '{}'::text[]), now(), now() + interval '48 hours'
    FROM public.listings l
   WHERE l.status = 'pending_review'
     AND NOT EXISTS (SELECT 1 FROM public.moderation_items i
                      WHERE i.kind = 'listing' AND i.target_id = l.id AND i.status = 'open')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_backfill_held_listings() OWNER TO moz_moderation;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_moderation;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_backfill_held_listings() FROM PUBLIC;--> statement-breakpoint
SELECT public.moderation_backfill_held_listings();--> statement-breakpoint

-- L5: only the caller's own blocks (one side must be app_user_id(); none signed in → false).
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_blocks;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_blocked_between(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_a IS NOT NULL AND p_b IS NOT NULL
     AND (SELECT public.app_user_id()) IN (p_a, p_b)
     AND EXISTS (
    SELECT 1 FROM public.user_blocks b
     WHERE (b.blocker_id = p_a AND b.blocked_id = p_b) OR (b.blocker_id = p_b AND b.blocked_id = p_a))
$$;--> statement-breakpoint

-- QA Q1: the seller's own actions carry a refused appeal's reason (one decision per item, so one refusal per item).
DROP FUNCTION public.moderation_own_actions();--> statement-breakpoint
CREATE FUNCTION public.moderation_own_actions()
RETURNS TABLE (action_id uuid, item_kind text, target_id uuid, action text, reason text, created_at timestamptz,
  appeal_status text, appeal_until timestamptz, appeal_reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := public.app_user_id();
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'moderation_own_actions: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT a.id, i.kind::text, i.target_id, a.action::text, a.reason, a.created_at, ap.status::text,
           a.created_at + interval '30 days',
           CASE WHEN ap.status = 'denied' THEN
             (SELECT d.reason FROM public.moderation_actions d
               WHERE d.item_id = a.item_id AND d.action = 'appeal_deny'
               ORDER BY d.created_at DESC, d.id DESC LIMIT 1)
           END
      FROM public.moderation_actions a
      JOIN public.moderation_items i ON i.id = a.item_id
      LEFT JOIN public.moderation_appeals ap ON ap.action_id = a.id
     WHERE i.subject_user_id = v_user AND i.kind IN ('listing', 'seller')
       AND a.action IN ('remove', 'warn', 'suspend')
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 200;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.moderation_own_actions() OWNER TO moz_moderation;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_moderation;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.moderation_own_actions() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.moderation_own_actions() TO moz_app;
