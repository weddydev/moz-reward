-- P3-03 the shop's side of private feedback (PRODUCT §7; COMPLIANCE §1; docs/phases/P3-03-plan.md §3):
-- * feedback: the shop's team, or an admin's read-only view of the shop, reads it. Still nobody changes or deletes it.
-- * feedback_replies: one per feedback, written by the team and never changed. The app can't read who wrote it.
-- * customer_erase (0082's body word for word plus one update) empties the replies to the erased customer's feedback.
--   After 24 months a reply goes with its feedback, by the foreign key.
-- contract: none needed (a new table, policies and grants; the replaced function refuses nothing new).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "feedback_replies" (
	"feedback_id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"body" text,
	"replied_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_replies_body" CHECK ("feedback_replies"."body" IS NULL OR char_length("feedback_replies"."body") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "feedback_replies" ADD CONSTRAINT "feedback_replies_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_replies" ADD CONSTRAINT "feedback_replies_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_replies_shop_idx" ON "feedback_replies" USING btree ("shop_id");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON feedback_replies FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON feedback_replies FROM moz_worker;--> statement-breakpoint
GRANT INSERT ON feedback_replies TO moz_app;--> statement-breakpoint
GRANT SELECT (feedback_id, shop_id, body, created_at) ON feedback_replies TO moz_app;--> statement-breakpoint
ALTER TABLE feedback_replies ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE feedback_replies FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY feedback_team_read ON feedback AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY feedback_replies_team_read ON feedback_replies AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY feedback_replies_own_read ON feedback_replies AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM feedback f JOIN memberships m ON m.id = f.membership_id
                      WHERE f.id = feedback_replies.feedback_id AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
-- Signed and stamped by the database, about the team's own shop's feedback.
CREATE POLICY feedback_replies_team_insert ON feedback_replies AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop())
         AND replied_by = (SELECT app_user_id()) AND created_at = now() AND body IS NOT NULL
         AND EXISTS (SELECT 1 FROM feedback f
                      WHERE f.id = feedback_replies.feedback_id AND f.shop_id = feedback_replies.shop_id));--> statement-breakpoint

-- ── erasure ─────────────────────────────────────────────────────────────────────────────────────────────────
GRANT SELECT (id) ON feedback TO moz_erasure;--> statement-breakpoint
GRANT SELECT (feedback_id, body), UPDATE (body) ON feedback_replies TO moz_erasure;--> statement-breakpoint
CREATE POLICY feedback_replies_erasure ON feedback_replies AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.customer_erase(p_request uuid)
RETURNS TABLE (outcome text, user_id uuid, counts jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  u record;
  o record;
  v_email text;
  v_user uuid;
  n_sessions integer;
  n_codes integer;
  n_requests integer;
  n_exports integer;
  n_recoveries integer;
  n_staff integer;
  n_notes integer;
  n_notices integer;
  n_invites integer;
  n_photos integer;
  n_redacted integer;
  n_dead integer;
  n_saved integer;
  n_private integer;
  n_feedback integer;
  n_replies integer;
BEGIN
  SELECT d.id, d.user_id, d.kind, d.status INTO r FROM public.data_requests d WHERE d.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.kind <> 'deletion' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::jsonb;
    RETURN;
  END IF;
  v_user := r.user_id;
  SELECT x.id, x.email, x.erased_at INTO u FROM public.users x WHERE x.id = v_user FOR UPDATE;
  IF FOUND AND u.erased_at IS NOT NULL THEN
    IF r.status = 'pending' THEN
      UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
    END IF;
    RETURN QUERY SELECT 'already'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RETURN QUERY SELECT 'not_pending'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    RETURN QUERY SELECT 'admin'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  -- [12] C-122: the only active owner of a shop that isn't closed can't be erased. Each shop's owners are locked the
  -- way the last-owner trigger locks them (advisory lock, then the other owners FOR UPDATE), so a concurrent
  -- transfer or demotion can't slip between this check and the delete below.
  FOR o IN SELECT s.id, s.shop_id FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
            WHERE s.user_id = v_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
            ORDER BY s.shop_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('shop_owners:' || o.shop_id::text, 0));
    IF public.shop_lock_other_owners(o.shop_id, o.id) < 1 THEN
      RETURN QUERY SELECT 'sole_owner'::text, v_user, NULL::jsonb;
      RETURN;
    END IF;
  END LOOP;

  v_email := lower(u.email);
  -- The confirmation goes to the old address once (the job deletes this row when it has sent it).
  INSERT INTO public.erasure_notices (request_id, email) VALUES (p_request, v_email);

  -- Sign-in: every way in goes. [4] Better Auth keeps a link's address (or the user id) in `value`.
  DELETE FROM public.accounts a WHERE a.user_id = v_user;
  DELETE FROM public.two_factors t WHERE t.user_id = v_user;
  DELETE FROM public.passkeys p WHERE p.user_id = v_user;
  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  GET DIAGNOSTICS n_sessions = ROW_COUNT;
  DELETE FROM public.verifications v
   WHERE strpos(lower(v.identifier), v_email) > 0 OR strpos(lower(coalesce(v.value, '')), v_email) > 0
      OR strpos(coalesce(v.value, ''), v_user::text) > 0;

  -- The person: anonymised in place (the ids stay, so ledger and audit rows keep pointing at a pseudonym).
  UPDATE public.users x
     SET name = 'Former member', email = 'erased+' || v_user::text || '@erased.invalid', email_verified = false,
         image = NULL, two_factor_enabled = false, erased_at = now()
   WHERE x.id = v_user;
  UPDATE public.customer_profiles p
     SET full_name = 'Former member', phone_enc = NULL, phone_key_id = NULL, phone_hash = NULL,
         birthday_day = NULL, birthday_month = NULL, sound_on = NULL, reduce_motion = NULL,
         is_adult_confirmed = false, adult_confirmed_at = NULL, age_declared_at = NULL, erased_at = now()
   WHERE p.user_id = v_user;
  -- [9] the admins' block reasons are free text about the person.
  UPDATE public.account_blocks b SET reason = NULL, unblock_reason = NULL
   WHERE b.user_id = v_user AND (b.reason IS NOT NULL OR b.unblock_reason IS NOT NULL);
  -- C-115: the shops' notes about them (free text).
  DELETE FROM public.member_notes n WHERE n.member_user_id = v_user;
  GET DIAGNOSTICS n_notes = ROW_COUNT;

  -- Nothing new happens for them: live codes voided, open requests cancelled (and a shop's note on any request
  -- of theirs dropped: free text), open exports cancelled and ready ones' links ended [11], live recoveries cancelled.
  UPDATE public.redemption_codes c SET status = 'voided', voided_at = now(), void_reason = 'erased'
   WHERE c.status = 'live' AND c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  UPDATE public.point_requests q SET status = 'cancelled', decided_at = now()
   WHERE q.user_id = v_user AND q.status IN ('pending', 'awaiting_owner');
  GET DIAGNOSTICS n_requests = ROW_COUNT;
  UPDATE public.point_requests q SET reject_note = NULL WHERE q.user_id = v_user AND q.reject_note IS NOT NULL;
  UPDATE public.data_requests d SET status = 'cancelled', finished_at = now()
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.status = 'pending';
  GET DIAGNOSTICS n_exports = ROW_COUNT;
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.link_token_hash IS NOT NULL;
  UPDATE public.account_recoveries a
     SET status = 'cancelled', cancelled_at = now(), cancel_source = 'erasure', new_email = NULL,
         confirm_token_hash = NULL, cancel_token_hash = NULL
   WHERE a.user_id = v_user AND a.status IN ('open', 'approved');
  GET DIAGNOSTICS n_recoveries = ROW_COUNT;
  -- Every request of theirs (all ended now) loses the addresses: the old one, the new one's key and masked form.
  UPDATE public.account_recoveries a
     SET old_email = NULL, new_email_masked = 'erased',
         new_email_key = substr(md5(a.id::text || clock_timestamp()::text || random()::text), 1, 22)
   WHERE a.user_id = v_user;

  -- Teams: every row goes, except a closed shop's last active owner (the last-owner trigger keeps that one) [12].
  DELETE FROM public.shop_staff s
   WHERE s.user_id = v_user
     AND NOT (s.role = 'owner' AND s.active
              AND EXISTS (SELECT 1 FROM public.shops sh WHERE sh.id = s.shop_id AND sh.status = 'closed')
              AND NOT EXISTS (SELECT 1 FROM public.shop_staff x
                               WHERE x.shop_id = s.shop_id AND x.role = 'owner' AND x.active AND x.id <> s.id));
  GET DIAGNOSTICS n_staff = ROW_COUNT;
  -- [4] Invites to the old address: open ones revoked; every one's address replaced.
  UPDATE public.staff_invites i SET revoked_at = now(), updated_at = now()
   WHERE i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.staff_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email;
  GET DIAGNOSTICS n_invites = ROW_COUNT;

  -- Their own notices go; queued and dead-lettered jobs carry ids only, but any that name the address are redacted.
  DELETE FROM public.notifications n WHERE n.user_id = v_user;
  GET DIAGNOSTICS n_notices = ROW_COUNT;
  -- C-200: their saved offers (bookmarks: their own preference, nothing a shop or the ledger needs).
  DELETE FROM public.saved_offers so WHERE so.user_id = v_user;
  GET DIAGNOSTICS n_saved = ROW_COUNT;
  -- C-204: the private offers they were sent (their own Accept / Skip; the shop never reads them). Their claims stay,
  -- pseudonymous like the ledger (the offer's stock and per-customer limit count them); their live claim codes were
  -- voided with the redeem codes above (C-71's rule, as on leaving).
  DELETE FROM public.private_offers po
   WHERE po.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_private = ROW_COUNT;
  -- P3-01: the words of their private feedback go; its rating, chips and date stay with the shop.
  UPDATE public.feedback f SET note = NULL
   WHERE f.note IS NOT NULL
     AND f.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_feedback = ROW_COUNT;
  -- P3-03: so do the words of the shops' replies to it (they may name the customer).
  UPDATE public.feedback_replies fr SET body = NULL
   WHERE fr.body IS NOT NULL
     AND fr.feedback_id IN (SELECT f.id FROM public.feedback f JOIN public.memberships m ON m.id = f.membership_id
                             WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_replies = ROW_COUNT;
  UPDATE public.outbox x SET payload = '{"redacted":"erasure"}'::jsonb, last_error = NULL
   WHERE strpos(lower(x.payload::text), v_email) > 0 OR strpos(lower(coalesce(x.last_error, '')), v_email) > 0;
  GET DIAGNOSTICS n_redacted = ROW_COUNT;
  UPDATE public.failed_jobs f SET payload = '{"redacted":"erasure"}'::jsonb, error = '[redacted]'
   WHERE strpos(lower(f.payload::text), v_email) > 0 OR strpos(lower(f.error), v_email) > 0;
  GET DIAGNOSTICS n_dead = ROW_COUNT;

  -- Receipt photos: released now; the job deletes their files after the commit (the hourly sweep if it can't).
  UPDATE public.uploads up SET released_at = now()
   WHERE up.status = 'ready' AND up.released_at IS NULL
     AND up.id IN (SELECT rc.photo_upload_id FROM public.receipts rc
                    WHERE rc.photo_upload_id IS NOT NULL
                      AND rc.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user));
  GET DIAGNOSTICS n_photos = ROW_COUNT;

  UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
  RETURN QUERY SELECT 'erased'::text, v_user, jsonb_build_object(
    'sessions', n_sessions, 'codes', n_codes, 'requests', n_requests, 'exports', n_exports,
    'recoveries', n_recoveries, 'teams', n_staff, 'notes', n_notes, 'notices', n_notices, 'invites', n_invites,
    'photos', n_photos, 'redactedJobs', n_redacted + n_dead, 'savedOffers', n_saved,
    'privateOffers', n_private, 'feedbackNotes', n_feedback,
    'feedbackReplies', n_replies);
END;
$$;
