-- W7 part 1 (C-327, docs/plans/review-account.md W3, A1, A5, A7, A9): Google Play's review account.
-- * review_account_ensure(): creates, idempotently, the review customer (complete profile, no personal data: no phone,
--   no birthday, a `.invalid` email), the review seller (A1: never signs in, three sample listings), and the review
--   shop (a made-up café with its programme; no staff, no plan, no billing, no Google place id) with the customer's
--   membership. Dated content (stamps, offers, Daily Drop) comes from the refresh job when the switch goes on (Q2,
--   part 3). Owner-only; the test fixture calls the same function after each truncate.
-- * is_review_user(uuid) / is_review_shop(uuid): the one constant set the A7 filters use (also in
--   src/server/auth/review-account.ts).
-- * The seal, for every role but migrations (moz_owner) and a local superuser (synthetic_seal_caller_allowed, 0144):
--   - users (both): DELETE; a change of id, email, email_verified, two_factor_enabled, name or erased_at. blocked_at
--     stays open as the emergency stop.
--   - accounts, two_factors, passkeys, shop_staff, admin_members, account_recoveries (both): any row.
--   - sessions: any row for the seller. data_requests: a deletion request (customer), any request (seller).
--   - customer_profiles: the customer's can't be edited (sound and motion settings may) or removed; none for the seller.
--   - memberships: the customer only in the review shop, the review shop only the customer, the seller in none.
--   - shops (review shop): DELETE; a change of id, status, country, slug, shop_code, archived_at, closed_at or
--     google_place_id.
--   - staff_invites, plans, plan_reminders, payments, invoices, credit_notes, shop_tax_numbers, featured_slots,
--     referral_codes, referrals, nfc_tags, shop_staff (review shop), nfc_tag_batches naming it: any row.
--   - Market (A1): no new listing for the seller, no listing moved to or from a review user; reveals, blocks and
--     reports only between the review customer and the review users' listings.
-- * Part 3: moz_auth may turn the `review_access` switch off (and nothing else in feature_flags).
-- contract: none needed (new rows, functions, triggers and one policy; insert-only, no column or signature changes).
SET lock_timeout = '5s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.is_review_user(p_id uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_id IN ('e7e1e400-0000-4000-8000-000000000001'::uuid, 'e7e1e400-0000-4000-8000-000000000002'::uuid);
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.is_review_shop(p_id uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT p_id = 'e7e1e400-0000-4000-8000-000000000003'::uuid;
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_review_user(uuid) TO PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_review_shop(uuid) TO PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_account_ensure() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user constant uuid := 'e7e1e400-0000-4000-8000-000000000001';
  v_seller constant uuid := 'e7e1e400-0000-4000-8000-000000000002';
  v_shop constant uuid := 'e7e1e400-0000-4000-8000-000000000003';
  v_sample constant text := 'A sample listing for Google Play''s app review. Not for sale.';
BEGIN
  INSERT INTO public.users (id, name, email, email_verified) VALUES
    (v_user, 'Play Reviewer', 'play-review@mozrewards.invalid', true),
    (v_seller, 'Sample seller', 'play-review-seller@mozrewards.invalid', true)
  ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.users
       WHERE (id = v_user AND email = 'play-review@mozrewards.invalid')
          OR (id = v_seller AND email = 'play-review-seller@mozrewards.invalid')) <> 2 THEN
    RAISE EXCEPTION 'review_account_ensure: a review account id or email is taken by another account';
  END IF;

  INSERT INTO public.customer_profiles (user_id, full_name, member_id, age_declared_at)
  VALUES (v_user, 'Play Reviewer', 'PRVW22', now())
  ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM public.customer_profiles WHERE user_id = v_user AND member_id = 'PRVW22') THEN
    RAISE EXCEPTION 'review_account_ensure: the review member id is taken by another account';
  END IF;

  INSERT INTO public.shops (id, slug, shop_code, name, category, description, town, status, country)
  VALUES (v_shop, 'play-review-cafe', 'PRVWSH', 'Sample Café', 'cafe',
          'A made-up café for Google Play''s app review. Not a real business.', 'Testbury', 'active', 'GB')
  ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_shop AND slug = 'play-review-cafe' AND shop_code = 'PRVWSH') THEN
    RAISE EXCEPTION 'review_account_ensure: the review shop id, slug or code is taken by another shop';
  END IF;

  -- created_by has no foreign key; the nil id marks a programme no person made.
  INSERT INTO public.loyalty_programs (id, shop_id, version, earn_mode, earn_rate, ingot_size, main_reward, milestones,
                                       streak, tiers, reward_valid_days, active_from, rewards_from, created_by)
  VALUES ('e7e1e400-0000-4000-8000-000000000004', v_shop, 1, 'per_visit', 100, 1000,
          '{"text": "Free drink of your choice"}',
          '[{"reward": "Free pastry", "percent": 50, "isMystery": false}]',
          '{"bonusGold": 50}', '{"gold": 5, "silver": 2}', 90, now(), now(),
          '00000000-0000-0000-0000-000000000000')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.memberships (id, user_id, shop_id)
  VALUES ('e7e1e400-0000-4000-8000-000000000005', v_user, v_shop)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.marketplace_sellers (user_id, seller_code) VALUES (v_seller, 'prvw00000002')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.listings (id, seller_id, status, title, description, price_pence, category, area_label,
                               seller_type, expires_at, currency) VALUES
    ('e7e1e400-0000-4000-8000-000000000011', v_seller, 'active', 'Sample: desk lamp', v_sample, 1500, 'other',
     'Testbury', 'private', now() + interval '30 days', 'GBP'),
    ('e7e1e400-0000-4000-8000-000000000012', v_seller, 'active', 'Sample: phone case', v_sample, 800, 'mobiles',
     'Testbury', 'private', now() + interval '30 days', 'GBP'),
    ('e7e1e400-0000-4000-8000-000000000013', v_seller, 'active', 'Sample: headphones', v_sample, 2500,
     'electronics', 'Testbury', 'private', now() + interval '30 days', 'GBP')
  ON CONFLICT DO NOTHING;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_account_ensure() FROM PUBLIC;--> statement-breakpoint

-- On staging and production the migrator is moz_owner: it owns these tables, RLS is forced on them and it has no
-- BYPASSRLS, so the rows would be refused (as in 0077). Off for this one call, on again in the same transaction.
ALTER TABLE public.customer_profiles NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.shops NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.loyalty_programs NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.memberships NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.marketplace_sellers NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.listings NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
SELECT public.review_account_ensure();--> statement-breakpoint
-- The membership's deferred consent check runs now: an ALTER TABLE is refused while it is pending.
SET CONSTRAINTS public.memberships_consent_recorded IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS public.memberships_consent_recorded DEFERRED;--> statement-breakpoint
ALTER TABLE public.customer_profiles FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.shops FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.loyalty_programs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.memberships FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.marketplace_sellers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.listings FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- The seal. Each refusal names `<table>_review_sealed`. Triggers are named `<table>_00_…` so they run before the
-- table's own guards (BEFORE triggers fire in name order) and the refusal is always the seal's.
CREATE OR REPLACE FUNCTION public.review_seal_refuse(p_table text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '%: the Play review account is sealed', p_table
    USING ERRCODE = 'insufficient_privilege', CONSTRAINT = p_table || '_review_sealed';
END;
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.review_seal_refuse(text) TO PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_user() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.is_review_user(OLD.id) AND NOT public.synthetic_seal_caller_allowed()
     AND (TG_OP = 'DELETE'
          OR (NEW.id, NEW.email, NEW.email_verified, NEW.two_factor_enabled, NEW.name, NEW.erased_at)
             IS DISTINCT FROM (OLD.id, OLD.email, OLD.email_verified, OLD.two_factor_enabled, OLD.name, OLD.erased_at))
  THEN
    PERFORM public.review_seal_refuse('users');
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_user() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER users_00_review_seal BEFORE DELETE OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user();--> statement-breakpoint

-- TG_ARGV[0]: 'users' refuses a row for either review user, 'seller' for the seller only.
CREATE OR REPLACE FUNCTION public.review_seal_user_child() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (CASE TG_ARGV[0]
        WHEN 'seller' THEN NEW.user_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid
        ELSE public.is_review_user(NEW.user_id) END)
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse(TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_user_child() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER accounts_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER two_factors_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.two_factors
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER passkeys_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.passkeys
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER shop_staff_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER admin_members_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.admin_members
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER account_recoveries_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.account_recoveries
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('users');--> statement-breakpoint
CREATE TRIGGER sessions_00_review_seal BEFORE INSERT OR UPDATE OF user_id ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_user_child('seller');--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_data_request() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.is_review_user(NEW.user_id)
     AND (NEW.kind = 'deletion' OR NEW.user_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid)
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse('data_requests');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_data_request() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER data_requests_00_review_seal BEFORE INSERT OR UPDATE OF user_id, kind ON public.data_requests
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_data_request();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_profile() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.synthetic_seal_caller_allowed() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF (TG_OP = 'INSERT' AND public.is_review_user(NEW.user_id))
     OR (TG_OP = 'DELETE' AND public.is_review_user(OLD.user_id))
     OR (TG_OP = 'UPDATE' AND (public.is_review_user(OLD.user_id) OR public.is_review_user(NEW.user_id))
         AND (NEW.user_id, NEW.full_name, NEW.phone_enc, NEW.phone_hash, NEW.phone_key_id, NEW.birthday_day,
              NEW.birthday_month, NEW.member_id, NEW.is_adult_confirmed, NEW.adult_confirmed_at, NEW.age_declared_at,
              NEW.terms_version, NEW.terms_agreed_at, NEW.erased_at)
             IS DISTINCT FROM
             (OLD.user_id, OLD.full_name, OLD.phone_enc, OLD.phone_hash, OLD.phone_key_id, OLD.birthday_day,
              OLD.birthday_month, OLD.member_id, OLD.is_adult_confirmed, OLD.adult_confirmed_at, OLD.age_declared_at,
              OLD.terms_version, OLD.terms_agreed_at, OLD.erased_at)) THEN
    PERFORM public.review_seal_refuse('customer_profiles');
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_profile() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_00_review_seal BEFORE INSERT OR UPDATE OR DELETE ON public.customer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_profile();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.user_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid
      OR (NEW.user_id = 'e7e1e400-0000-4000-8000-000000000001'::uuid) <> public.is_review_shop(NEW.shop_id))
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse('memberships');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_membership() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER memberships_00_review_seal BEFORE INSERT OR UPDATE OF user_id, shop_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_membership();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_shop() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.is_review_shop(OLD.id) AND NOT public.synthetic_seal_caller_allowed()
     AND (TG_OP = 'DELETE'
          OR (NEW.id, NEW.status, NEW.country, NEW.slug, NEW.shop_code, NEW.archived_at, NEW.closed_at,
              NEW.google_place_id)
             IS DISTINCT FROM
             (OLD.id, OLD.status, OLD.country, OLD.slug, OLD.shop_code, OLD.archived_at, OLD.closed_at,
              OLD.google_place_id)) THEN
    PERFORM public.review_seal_refuse('shops');
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_shop() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shops_00_review_seal BEFORE DELETE OR UPDATE ON public.shops
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_shop_child() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.is_review_shop(NEW.shop_id) AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse(TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_shop_child() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER shop_staff_01_review_shop_seal BEFORE INSERT OR UPDATE OF shop_id ON public.shop_staff
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER staff_invites_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.staff_invites
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER plans_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.plans
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER plan_reminders_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.plan_reminders
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER payments_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER invoices_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER credit_notes_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER shop_tax_numbers_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.shop_tax_numbers
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER featured_slots_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.featured_slots
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER referral_codes_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.referral_codes
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER referrals_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint
CREATE TRIGGER nfc_tags_00_review_seal BEFORE INSERT OR UPDATE OF shop_id ON public.nfc_tags
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_shop_child();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_tag_batch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF 'e7e1e400-0000-4000-8000-000000000003'::uuid = ANY (NEW.shop_ids)
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse('nfc_tag_batches');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_tag_batch() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER nfc_tag_batches_00_review_seal BEFORE INSERT OR UPDATE OF shop_ids ON public.nfc_tag_batches
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_tag_batch();--> statement-breakpoint

-- Market (A1).
CREATE OR REPLACE FUNCTION public.review_seal_listing() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.synthetic_seal_caller_allowed()
     AND ((TG_OP = 'INSERT' AND NEW.seller_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid)
          OR (TG_OP = 'UPDATE' AND NEW.seller_id IS DISTINCT FROM OLD.seller_id
              AND (public.is_review_user(OLD.seller_id) OR public.is_review_user(NEW.seller_id)))) THEN
    PERFORM public.review_seal_refuse('listings');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_listing() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listings_00_review_seal BEFORE INSERT OR UPDATE OF seller_id ON public.listings
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_listing();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_reveal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.viewer_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid
      OR (NEW.viewer_id = 'e7e1e400-0000-4000-8000-000000000001'::uuid) <> public.is_review_user(NEW.seller_id))
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse('listing_reveals');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_reveal() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER listing_reveals_00_review_seal BEFORE INSERT OR UPDATE OF viewer_id, seller_id ON public.listing_reveals
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_reveal();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_block() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (public.is_review_user(NEW.blocker_id) OR public.is_review_user(NEW.blocked_id))
     AND NOT (NEW.blocker_id = 'e7e1e400-0000-4000-8000-000000000001'::uuid
              AND NEW.blocked_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid)
     AND NOT public.synthetic_seal_caller_allowed() THEN
    PERFORM public.review_seal_refuse('user_blocks');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_block() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER user_blocks_00_review_seal BEFORE INSERT OR UPDATE ON public.user_blocks
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_block();--> statement-breakpoint

-- A report's subject sits on its moderation item, which forces RLS: read by a definer owned by moz_moderation (which
-- reads every item, 0129), returning the subject id alone.
CREATE OR REPLACE FUNCTION public.review_report_subject(p_item uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT subject_user_id FROM public.moderation_items WHERE id = p_item;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.review_report_subject(uuid) OWNER TO moz_moderation;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_moderation;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_report_subject(uuid) FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_seal_report() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.synthetic_seal_caller_allowed() THEN
    RETURN NEW;
  END IF;
  -- Deleting or erasing a reporter only empties reporter_id (the FK's SET NULL runs as the table's owner, the erasure
  -- as moz_erasure): it names nobody new, and those roles may not read the subject.
  IF TG_OP = 'UPDATE' AND NEW.reporter_id IS NULL AND NEW.item_id = OLD.item_id THEN
    RETURN NEW;
  END IF;
  IF NEW.reporter_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid
     OR (NEW.reporter_id IS NOT DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid)
        <> COALESCE(public.is_review_user(public.review_report_subject(NEW.item_id)), false) THEN
    PERFORM public.review_seal_refuse('moderation_reports');
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_seal_report() FROM PUBLIC;--> statement-breakpoint
-- The trigger runs as the inserting role: reports are made only through moderation_report(), a definer owned by
-- moz_moderation. Any other role inserting a report fails closed (no grant on the subject reader).
GRANT EXECUTE ON FUNCTION public.review_report_subject(uuid) TO moz_moderation;--> statement-breakpoint
CREATE TRIGGER moderation_reports_00_review_seal BEFORE INSERT OR UPDATE OF item_id, reporter_id ON public.moderation_reports
  FOR EACH ROW EXECUTE FUNCTION public.review_seal_report();--> statement-breakpoint

-- Part 3 (A6): 100 failed review sign-ins in a day turn the switch off from the sign-in itself, which runs as moz_auth.
-- All that role may write here: this one row, to off, in nobody's name (it can never turn anything on).
GRANT UPDATE (enabled, updated_by, updated_at) ON public.feature_flags TO moz_auth;--> statement-breakpoint
CREATE POLICY feature_flags_review_stop ON public.feature_flags AS PERMISSIVE FOR UPDATE TO moz_auth
  USING (key = 'review_access') WITH CHECK (key = 'review_access' AND NOT enabled AND updated_by IS NULL);
