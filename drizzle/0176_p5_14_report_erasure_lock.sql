-- P5-14 (follow-up 513): a report can't slip past an erasure. Erasure locks the person's users row FOR UPDATE, then cuts
-- their id from the reports and items it finds; a report sent in that instant waited on its foreign key only and was
-- then stored with the erased person's id. moderation_report now takes KEY SHARE on the reporter's and the reported
-- person's users rows, in id order, before it writes, and answers 'gone' if either is erased (as 0085 did for feedback).
-- * moderation_open_on_sight takes the same lock on the person it opens an item about; a listing then answers 'gone',
--   a seller 'not_found', as both do after an erasure. The rest of its body is 0129's.
-- * Locking needs UPDATE on a column and an UPDATE policy's USING: moz_moderation gets UPDATE (id) with WITH CHECK
--   (false), so its definers can lock the row and no statement can change it. The rest of the body is 0129's.
-- * 0143's rule: a role that holds a write grant on users may run the sealed account's lookup, so its trigger never fails.
-- * Never in one release with 0173: that locks ledger_entries and this waits for users, and pending migrations run in
--   one transaction. 0173 goes live with an earlier release.
-- * Both tables are locked first, sessions before users as a sign-in takes them (the new session, then its person):
--   0179 changes sessions in the same transaction, and would else wait for a sign-in that waits for users.
-- contract: none needed (same signature, owner, grants and answers; one policy that refuses every update).
SET lock_timeout = '5s';--> statement-breakpoint
LOCK TABLE sessions, users IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
GRANT SELECT (id, erased_at), UPDATE (id) ON users TO moz_moderation;--> statement-breakpoint
CREATE POLICY users_moderation ON users AS PERMISSIVE FOR SELECT TO moz_moderation USING (true);--> statement-breakpoint
CREATE POLICY users_moderation_lock ON users AS PERMISSIVE FOR UPDATE TO moz_moderation USING (true) WITH CHECK (false);--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_break_glass_user(uuid) TO moz_moderation;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.moderation_report(p_kind text, p_target uuid, p_reason text, p_details text,
  p_report_id uuid, p_item_id uuid)
RETURNS TABLE (outcome text, report_id uuid, item_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := public.app_user_id();
  v_scope text := public.app_scope();
  v_shop uuid;
  v_subject uuid;
  v_status text;
  v_expires timestamptz;
  v_note text;
  v_item uuid;
  v_report uuid;
  v_open integer;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('listing', 'seller', 'offer', 'feedback') OR p_target IS NULL
     OR p_report_id IS NULL OR p_item_id IS NULL
     OR p_reason IS NULL OR NOT (p_reason = ANY (CASE p_kind
          WHEN 'seller' THEN ARRAY['scam', 'harassment', 'impersonation', 'other']
          WHEN 'feedback' THEN ARRAY['abusive', 'personal_info', 'spam', 'other']
          ELSE ARRAY['prohibited_item', 'scam', 'misleading', 'offensive', 'contact_details', 'other'] END))
     OR (p_details IS NOT NULL AND char_length(p_details) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'moderation_report: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF v_user IS NULL OR (p_kind = 'feedback' AND (v_scope IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()))
     OR (p_kind <> 'feedback' AND v_scope IS DISTINCT FROM 'customer') THEN
    RAISE EXCEPTION 'moderation_report: a customer reports listings, sellers and offers; a shop team its feedback'
      USING ERRCODE = '42501';
  END IF;
  IF p_kind = 'listing' THEN
    SELECT l.seller_id, l.status::text, l.expires_at INTO v_subject, v_status, v_expires
      FROM public.listings l WHERE l.id = p_target;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_subject = v_user THEN
      RETURN QUERY SELECT 'own'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'pending_review' OR public.app_blocked_between(v_user, v_subject) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' OR NOT public.listing_seller_open(v_subject) THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status <> 'active' OR v_expires <= now() THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  ELSIF p_kind = 'seller' THEN
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_sellers s WHERE s.user_id = p_target)
       OR public.app_blocked_between(v_user, p_target) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF p_target = v_user THEN
      RETURN QUERY SELECT 'own'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF NOT public.listing_seller_open(p_target) THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    v_subject := p_target;
  ELSIF p_kind = 'offer' THEN
    SELECT o.shop_id, o.status::text INTO v_shop, v_status FROM public.offers o WHERE o.id = p_target;
    IF NOT FOUND OR v_status = 'draft' THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_status <> 'live' THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    SELECT f.shop_id, m.user_id, f.note INTO v_shop, v_subject, v_note
      FROM public.feedback f JOIN public.memberships m ON m.id = f.membership_id
     WHERE f.id = p_target AND f.shop_id = public.app_shop_id();
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    IF v_note IS NULL THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  END IF;
  -- Both accounts stay as they are until this report is stored: an erasure that came first has finished by now.
  SELECT count(*) FILTER (WHERE a.erased_at IS NULL) INTO v_open
    FROM (SELECT u.erased_at FROM public.users u WHERE u.id IN (v_user, v_subject) ORDER BY u.id FOR KEY SHARE) a;
  IF v_open < (CASE WHEN v_subject IS NULL OR v_subject = v_user THEN 1 ELSE 2 END) THEN
    RETURN QUERY SELECT 'gone'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO public.moderation_items AS i (id, kind, target_id, subject_user_id, shop_id, source, opened_at, sla_due_at)
  VALUES (p_item_id, p_kind::public.moderation_item_kind, p_target, v_subject, v_shop, 'report', now(),
          now() + interval '48 hours')
  ON CONFLICT (kind, target_id) WHERE status = 'open'
    DO UPDATE SET sla_due_at = LEAST(i.sla_due_at, excluded.sla_due_at)
  RETURNING i.id INTO v_item;
  INSERT INTO public.moderation_reports AS r (id, item_id, reporter_id, reporter_shop_id, reason, details)
  VALUES (p_report_id, v_item, v_user, CASE WHEN p_kind = 'feedback' THEN v_shop END,
          p_reason::public.moderation_report_reason, p_details)
  ON CONFLICT (reporter_id, item_id) DO NOTHING
  RETURNING r.id INTO v_report;
  IF v_report IS NULL THEN
    SELECT r.id INTO v_report FROM public.moderation_reports r WHERE r.item_id = v_item AND r.reporter_id = v_user;
    RETURN QUERY SELECT 'repeat'::text, v_report, v_item;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, v_report, v_item;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.moderation_open_on_sight(p_kind text, p_listing uuid, p_seller_code text, p_item_id uuid)
RETURNS TABLE (outcome text, item_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_target uuid;
  v_subject uuid;
  v_status text;
  v_item uuid;
BEGIN
  IF public.app_admin_role() IS NULL OR public.app_admin_role() NOT IN ('owner', 'moderator')
     OR public.app_user_id() IS NULL THEN
    RAISE EXCEPTION 'moderation_open_on_sight: admin Owner or Moderator only' USING ERRCODE = '42501';
  END IF;
  IF p_item_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('listing', 'seller')
     OR (p_kind = 'listing' AND (p_listing IS NULL OR p_seller_code IS NOT NULL))
     OR (p_kind = 'seller' AND (p_seller_code IS NULL OR p_listing IS NOT NULL)) THEN
    RAISE EXCEPTION 'moderation_open_on_sight: invalid arguments' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'listing' THEN
    SELECT l.id, l.seller_id, l.status::text INTO v_target, v_subject, v_status
      FROM public.listings l WHERE l.id = p_listing;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_status = 'removed' THEN
      RETURN QUERY SELECT 'gone'::text, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    SELECT s.user_id INTO v_target FROM public.marketplace_sellers s
     WHERE p_seller_code ~ '^[0-9a-hjkmnp-tv-z]{12}$' AND s.seller_code = p_seller_code;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid;
      RETURN;
    END IF;
    v_subject := v_target;
  END IF;
  -- The account stays as it is until the item is stored: an erasure that came first has finished by now.
  IF v_subject IS NOT NULL THEN
    PERFORM 1 FROM public.users u WHERE u.id = v_subject AND u.erased_at IS NULL FOR KEY SHARE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT (CASE WHEN p_kind = 'listing' THEN 'gone' ELSE 'not_found' END)::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;
  INSERT INTO public.moderation_items AS i (id, kind, target_id, subject_user_id, source, opened_at, sla_due_at)
  VALUES (p_item_id, p_kind::public.moderation_item_kind, v_target, v_subject, 'on_sight', now(),
          now() + interval '48 hours')
  ON CONFLICT (kind, target_id) WHERE status = 'open' DO NOTHING
  RETURNING i.id INTO v_item;
  IF v_item IS NULL THEN
    SELECT i.id INTO v_item FROM public.moderation_items i
     WHERE i.kind = p_kind::public.moderation_item_kind AND i.target_id = v_target AND i.status = 'open';
    RETURN QUERY SELECT 'open'::text, v_item;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, v_item;
END;
$$;
