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
--   - customer_profiles: the customer's can't be edited (sound and motion settings may) or removed; nor the seller's
--     (a name only: the Market shows no listing whose seller has no profile).
--   - memberships: the customer only in the review shop, the review shop only the customer, the seller in none.
--   - shops (review shop): DELETE; a change of id, status, country, slug, shop_code, archived_at, closed_at or
--     google_place_id.
--   - staff_invites, plans, plan_reminders, payments, invoices, credit_notes, shop_tax_numbers, featured_slots,
--     referral_codes, referrals, nfc_tags, shop_staff (review shop), nfc_tag_batches naming it: any row.
--   - Market (A1): no new listing for the seller, no listing moved to or from a review user; reveals, blocks and
--     reports only between the review customer and the review users' listings.
-- * Part 3b: review_content_refresh() / review_content_clean(), run by the worker's health tick while the switch is on /
--   off: definers owned by moz_deletion_start, whose policies for them name the review rows alone.
--   review_photo_enqueue(): a new photo on the review customer's listing always has a queue item.
-- * Part 4b: shops_review_wall / offers_review_wall (restrictive, moz_app), listing_seller_open and admin_overview leave
--   the review rows out for everyone else, and everyone else's out for the review customer.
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

-- The seller's three sample listings, live for 30 days: made with the accounts, and again by the refresh when the
-- retention job has deleted run-out ones.
CREATE OR REPLACE FUNCTION public.review_listings_ensure() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_seller constant uuid := 'e7e1e400-0000-4000-8000-000000000002';
  v_sample constant text := 'A sample listing for Google Play''s app review. Not for sale.';
BEGIN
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
REVOKE ALL ON FUNCTION public.review_listings_ensure() FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.review_account_ensure() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user constant uuid := 'e7e1e400-0000-4000-8000-000000000001';
  v_seller constant uuid := 'e7e1e400-0000-4000-8000-000000000002';
  v_shop constant uuid := 'e7e1e400-0000-4000-8000-000000000003';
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

  -- The reviewer is 18+, or the number reveal refuses them. The listings' number isn't here: the app encrypts it, so the
  -- worker's refresh seals it (src/server/services/review-numbers.ts).
  INSERT INTO public.customer_profiles (user_id, full_name, member_id, age_declared_at, is_adult_confirmed,
                                        adult_confirmed_at)
  VALUES (v_user, 'Play Reviewer', 'PRVW22', now(), true, now()),
         (v_seller, 'Sample Seller', 'PRVW33', now(), false, NULL)
  ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.customer_profiles
       WHERE (user_id = v_user AND member_id = 'PRVW22') OR (user_id = v_seller AND member_id = 'PRVW33')) <> 2 THEN
    RAISE EXCEPTION 'review_account_ensure: a review member id is taken by another account';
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
  PERFORM public.review_listings_ensure();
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
     AND ((TG_OP = 'INSERT' AND NEW.seller_id = 'e7e1e400-0000-4000-8000-000000000002'::uuid
           AND current_user <> 'moz_deletion_start')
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

-- A moderator sees every photo the review customer lists, in case the code leaked. 0129 opens an item only for a listing
-- held for review: not for a seller's 4th listing ever, nor for a photo added to an approved one, and nobody else can
-- see those to report them. So a photo's first use opens one. An edit that only keeps or moves it attaches nothing.
CREATE OR REPLACE FUNCTION public.review_photo_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.moderation_items (id, kind, target_id, subject_user_id, source, opened_at, sla_due_at)
  SELECT gen_random_uuid(), 'listing', p.listing_id, NEW.owner_user_id, 'new_seller', now(), now() + interval '48 hours'
    FROM public.listing_photos p WHERE p.upload_id = NEW.id
  ON CONFLICT (kind, target_id) WHERE status = 'open' DO NOTHING;
  RETURN NULL;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_moderation;--> statement-breakpoint
ALTER FUNCTION public.review_photo_enqueue() OWNER TO moz_moderation;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_moderation;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_photo_enqueue() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER uploads_review_photo_enqueue AFTER UPDATE OF attached_at ON public.uploads
  FOR EACH ROW WHEN (OLD.attached_at IS NULL AND NEW.attached_at IS NOT NULL AND NEW.purpose::text = 'listing'
                     AND NEW.owner_user_id = 'e7e1e400-0000-4000-8000-000000000001'::uuid)
  EXECUTE FUNCTION public.review_photo_enqueue();--> statement-breakpoint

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
  USING (key = 'review_access') WITH CHECK (key = 'review_access' AND NOT enabled AND updated_by IS NULL);--> statement-breakpoint

-- Part 3b (A5, Q2): the dated content while the switch is on, and the clean-up while it is off. moz_worker may not write
-- offers and its retention guards refuse young rows, so both run as moz_deletion_start (a new role would
-- need a superuser on every host; this one's own policies reach only the calling customer, and the worker has none).
-- Every policy below is one of the fixed ids, so even a mistake in the functions can't reach another account or shop.
GRANT SELECT (key, enabled, updated_at, updated_by) ON public.feature_flags TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY feature_flags_review_read ON public.feature_flags AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (key = 'review_access');--> statement-breakpoint
GRANT SELECT, UPDATE ON public.memberships TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY memberships_review ON public.memberships AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (id = 'e7e1e400-0000-4000-8000-000000000005') WITH CHECK (id = 'e7e1e400-0000-4000-8000-000000000005');--> statement-breakpoint
GRANT SELECT, INSERT ON public.ledger_entries, public.rewards TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY ledger_entries_review ON public.ledger_entries AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (membership_id = 'e7e1e400-0000-4000-8000-000000000005')
  WITH CHECK (membership_id = 'e7e1e400-0000-4000-8000-000000000005');--> statement-breakpoint
CREATE POLICY rewards_review ON public.rewards AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (membership_id = 'e7e1e400-0000-4000-8000-000000000005')
  WITH CHECK (membership_id = 'e7e1e400-0000-4000-8000-000000000005');--> statement-breakpoint
-- rewards_guard reads the programme's reward validity as the inserting role.
GRANT SELECT ON public.loyalty_programs TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY loyalty_programs_review ON public.loyalty_programs AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (shop_id = 'e7e1e400-0000-4000-8000-000000000003');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.offers TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY offers_review ON public.offers AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (shop_id = 'e7e1e400-0000-4000-8000-000000000003')
  WITH CHECK (shop_id = 'e7e1e400-0000-4000-8000-000000000003');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.listings TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY listings_review ON public.listings AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (public.is_review_user(seller_id)) WITH CHECK (public.is_review_user(seller_id));--> statement-breakpoint
GRANT SELECT, UPDATE ON public.uploads TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY uploads_review ON public.uploads AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (owner_user_id = 'e7e1e400-0000-4000-8000-000000000001' OR shop_id = 'e7e1e400-0000-4000-8000-000000000003')
  WITH CHECK (owner_user_id = 'e7e1e400-0000-4000-8000-000000000001'
              OR shop_id = 'e7e1e400-0000-4000-8000-000000000003');--> statement-breakpoint
GRANT SELECT, DELETE ON public.push_subscriptions, public.feedback, public.point_requests, public.moderation_items
  TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY push_subscriptions_review ON public.push_subscriptions AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (user_id = 'e7e1e400-0000-4000-8000-000000000001') WITH CHECK (false);--> statement-breakpoint
CREATE POLICY feedback_review ON public.feedback AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (membership_id = 'e7e1e400-0000-4000-8000-000000000005') WITH CHECK (false);--> statement-breakpoint
-- 0139's policy was FOR ALL with no DELETE grant behind it: with the grant above it would reach the caller's own requests,
-- so it becomes the read and the update a deletion's start needs, on the same condition.
DROP POLICY point_requests_deletion_start ON public.point_requests;--> statement-breakpoint
CREATE POLICY point_requests_deletion_start_read ON public.point_requests AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (user_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY point_requests_deletion_start_update ON public.point_requests AS PERMISSIVE FOR UPDATE TO moz_deletion_start
  USING (user_id = public.app_user_id()) WITH CHECK (user_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY point_requests_review ON public.point_requests AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (user_id = 'e7e1e400-0000-4000-8000-000000000001') WITH CHECK (false);--> statement-breakpoint
-- The ids written out, not is_review_user(): so moderation_items_subject_idx serves the minute's look. The delete policy
-- repeats the clean-up's rule: nothing with a held word or a photo, nothing a moderator opened, nothing decided. It comes
-- after listing_photos' own policy below, which it reads through.
CREATE POLICY moderation_items_review ON public.moderation_items AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (subject_user_id IN ('e7e1e400-0000-4000-8000-000000000001', 'e7e1e400-0000-4000-8000-000000000002'));--> statement-breakpoint
-- Part 4a: what a reviewer claimed, saved, blocked or revealed, so the next one finds the offers and the listings again.
GRANT SELECT, DELETE ON public.offer_claims, public.saved_offers, public.user_blocks, public.listing_reveals
  TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY offer_claims_review ON public.offer_claims AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (membership_id = 'e7e1e400-0000-4000-8000-000000000005') WITH CHECK (false);--> statement-breakpoint
CREATE POLICY saved_offers_review ON public.saved_offers AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (user_id = 'e7e1e400-0000-4000-8000-000000000001') WITH CHECK (false);--> statement-breakpoint
CREATE POLICY user_blocks_review ON public.user_blocks AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (blocker_id = 'e7e1e400-0000-4000-8000-000000000001') WITH CHECK (false);--> statement-breakpoint
CREATE POLICY listing_reveals_review ON public.listing_reveals AS PERMISSIVE FOR ALL TO moz_deletion_start
  USING (viewer_id = 'e7e1e400-0000-4000-8000-000000000001') WITH CHECK (false);--> statement-breakpoint
GRANT SELECT (listing_id, upload_id) ON public.listing_photos TO moz_deletion_start;--> statement-breakpoint
CREATE POLICY listing_photos_review ON public.listing_photos AS PERMISSIVE FOR SELECT TO moz_deletion_start
  USING (listing_id IN (SELECT l.id FROM public.listings l
                         WHERE l.seller_id = 'e7e1e400-0000-4000-8000-000000000001'));--> statement-breakpoint
CREATE POLICY moderation_items_review_clean ON public.moderation_items AS PERMISSIVE FOR DELETE TO moz_deletion_start
  USING (subject_user_id IN ('e7e1e400-0000-4000-8000-000000000001', 'e7e1e400-0000-4000-8000-000000000002')
         AND status = 'open' AND source IN ('report', 'new_seller') AND matched_terms = '{}'
         AND NOT EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.listing_id = target_id));--> statement-breakpoint

-- Idempotent: what is still current stays as it is. A visit a week (the last six at first), each on the ledger with the
-- card's counters moved by the same gold (earn_rate 100, ingot 1000, as review_account_ensure() set the programme).
CREATE OR REPLACE FUNCTION public.review_content_refresh() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_shop constant uuid := 'e7e1e400-0000-4000-8000-000000000003';
  v_seller constant uuid := 'e7e1e400-0000-4000-8000-000000000002';
  m public.memberships%ROWTYPE;
  v_at timestamptz;
  v_banner uuid;
  v_day timestamptz;
  v_offer record;
BEGIN
  -- The same rule as reviewSwitchOn() (review-access.ts), so nothing is written while the switch is off.
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.key = 'review_access' AND f.enabled
                    AND f.updated_by IS NOT NULL AND f.updated_at > now() - interval '14 days') THEN
    RETURN;
  END IF;

  SELECT * INTO m FROM public.memberships WHERE id = 'e7e1e400-0000-4000-8000-000000000005' FOR UPDATE;
  IF m.id IS NOT NULL THEN
    SELECT max(created_at) INTO v_at FROM public.ledger_entries WHERE membership_id = m.id AND type = 'earn';
    v_at := greatest(v_at, now() - interval '42 days 3 hours');
    IF m.left_at IS NOT NULL OR v_at + interval '7 days' <= now() THEN
      m.joined_at := least(m.joined_at, v_at);
      WHILE v_at + interval '7 days' <= now() LOOP
        v_at := v_at + interval '7 days';
        INSERT INTO public.ledger_entries (id, membership_id, shop_id, type, points, program_version, idempotency_key, created_at)
        VALUES (gen_random_uuid(), m.id, v_shop, 'earn', 100, 1,
                'review-visit:' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS'), v_at);
        m.progress_gold := m.progress_gold + 100;
        m.purchase_count := m.purchase_count + 1;
        m.last_visit_at := v_at;
        m.ingot_started_at := coalesce(m.ingot_started_at, v_at);
        IF m.progress_gold >= 500 AND NOT (50 = ANY (m.milestones_reached)) THEN
          m.milestones_reached := m.milestones_reached || 50::smallint;
          INSERT INTO public.rewards (id, membership_id, shop_id, kind, label, ingot_number, milestone_percent,
                                      rewards_version, unlocked_at, expires_at)
          VALUES (gen_random_uuid(), m.id, v_shop, 'milestone', 'Free pastry', m.ingots_completed + 1, 50, 1, v_at,
                  v_at + interval '90 days')
          ON CONFLICT DO NOTHING;
        END IF;
        IF m.progress_gold >= 1000 THEN
          m.progress_gold := m.progress_gold - 1000;
          m.ingots_completed := m.ingots_completed + 1;
          m.milestones_reached := '{}';
          m.ingot_started_at := v_at;
          INSERT INTO public.rewards (id, membership_id, shop_id, kind, label, ingot_number, rewards_version, unlocked_at,
                                      expires_at)
          VALUES (gen_random_uuid(), m.id, v_shop, 'main', 'Free drink of your choice', m.ingots_completed, 1, v_at,
                  v_at + interval '90 days')
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
      UPDATE public.memberships SET left_at = NULL, joined_at = m.joined_at, progress_gold = m.progress_gold,
             purchase_count = m.purchase_count, last_visit_at = m.last_visit_at, ingot_started_at = m.ingot_started_at,
             ingots_completed = m.ingots_completed, milestones_reached = m.milestones_reached,
             tier = (CASE WHEN m.ingots_completed >= 5 THEN 'gold' WHEN m.ingots_completed >= 2 THEN 'silver'
                          ELSE 'bronze' END)::public.membership_tier
       WHERE id = m.id;
    END IF;
  END IF;

  PERFORM public.review_listings_ensure();
  UPDATE public.listings SET expires_at = now() + interval '30 days'
   WHERE seller_id = v_seller AND status = 'active' AND expires_at < now() + interval '15 days';

  -- A published offer needs a banner: the worker makes it first (review-content.ts).
  SELECT id INTO v_banner FROM public.uploads
   WHERE shop_id = v_shop AND purpose = 'offer_banner' AND status = 'ready' AND released_at IS NULL
   ORDER BY created_at LIMIT 1;
  IF v_banner IS NULL THEN RETURN; END IF;
  FOR v_offer IN SELECT * FROM (VALUES
      ('Two for one on hot drinks', 'Bring a friend: buy one hot drink and get another free.'),
      ('Free cookie with any lunch', 'Pick any lunch and choose a cookie on us.')) o(title, description) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.offers WHERE shop_id = v_shop AND kind = 'shop' AND status = 'live'
                      AND title = v_offer.title AND ends_at > now() + interval '15 days') THEN
      UPDATE public.offers SET status = 'ended', ended_at = now()
       WHERE shop_id = v_shop AND kind = 'shop' AND status = 'live' AND title = v_offer.title;
      INSERT INTO public.offers (id, shop_id, kind, status, title, description, banner_upload_id, starts_at, ends_at,
                                 audience, notify)
      VALUES (gen_random_uuid(), v_shop, 'shop', 'live', v_offer.title, v_offer.description, v_banner, now(),
              now() + interval '30 days', 'all', false);
    END IF;
  END LOOP;
  -- Today's Drop and tomorrow's, so there is one from midnight on.
  FOREACH v_day IN ARRAY ARRAY[now(), public.offer_local_date_end(now()) + interval '1 minute'] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.offers WHERE shop_id = v_shop AND kind = 'daily_drop'
                      AND local_date = public.offer_local_date(v_day)) THEN
      INSERT INTO public.offers (id, shop_id, kind, status, title, description, banner_upload_id, starts_at, ends_at,
                                 audience, notify)
      VALUES (gen_random_uuid(), v_shop, 'daily_drop', 'live', 'Free flavour shot today',
              'Add any syrup to your drink for free, today only.', v_banner, v_day,
              public.offer_local_date_end(v_day), 'all', false);
    END IF;
  END LOOP;
END;
$$;--> statement-breakpoint

-- ── part 4b: the review rows and everyone else's never meet (W4, A7) ───────────────────────────────────────────
-- The app filters say the same (src/server/repos/review-wall.ts). These hold for the release before this one too, and
-- for any read that forgets the filter: for moz_app the review shop and its offers exist only for the review customer,
-- and no other shop or offer exists for that customer. The ids are written out and the caller is read once per query.
-- Written as two halves the planner knows keep nearly every row: `(id = …) = (…)` is guessed at half of them, and the
-- offers feed then joined the shops in a nested loop (p95 29 ms to 304 ms, offers-feed.scale.test.ts).
CREATE POLICY shops_review_wall ON public.shops AS RESTRICTIVE FOR SELECT TO moz_app
  USING ((id <> 'e7e1e400-0000-4000-8000-000000000003'
          OR NOT ((SELECT public.app_user_id()) IS DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid))
         AND (id = 'e7e1e400-0000-4000-8000-000000000003'
              OR (SELECT public.app_user_id()) IS DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid));--> statement-breakpoint
CREATE POLICY offers_review_wall ON public.offers AS RESTRICTIVE FOR SELECT TO moz_app
  USING ((shop_id <> 'e7e1e400-0000-4000-8000-000000000003'
          OR NOT ((SELECT public.app_user_id()) IS DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid))
         AND (shop_id = 'e7e1e400-0000-4000-8000-000000000003'
              OR (SELECT public.app_user_id()) IS DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid));--> statement-breakpoint
-- The Market's one rule: CREATE OR REPLACE of 0129's listing_seller_open (owner moz_listing kept), which the live-read
-- policies and every read, reveal and report definer already ask. The first line is new: a review user's listings are
-- open only to the review customer, and nobody else's are.
CREATE OR REPLACE FUNCTION public.listing_seller_open(p_seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT (p_seller IN ('e7e1e400-0000-4000-8000-000000000001'::uuid, 'e7e1e400-0000-4000-8000-000000000002'::uuid))
         = (public.app_user_id() IS NOT DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid)
     AND EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = p_seller AND u.blocked_at IS NULL AND u.erased_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.marketplace_suspensions s WHERE s.user_id = p_seller)
$$;--> statement-breakpoint
-- The definers that answer for a shop or offer by its id skip the two policies above, so each says the same in one new
-- line: CREATE OR REPLACE of 0106's shop_happy_hours(), 0026's shop_reward_preview() and 0117's offer_banner_variants()
-- (the policies' twin), owner moz_rls and grants kept. The feed's search, near and featured definers return ids alone,
-- which every caller joins to the walled tables; game_board() answers a shop's own members only.
CREATE OR REPLACE FUNCTION public.shop_happy_hours(p_shop_ids uuid[], p_at timestamptz)
RETURNS TABLE (shop_id uuid, happy_hours jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.app_scope() IS NULL OR public.app_scope() NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'shop_happy_hours: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF p_at IS NULL OR p_shop_ids IS NULL OR cardinality(p_shop_ids) > 100 THEN
    RAISE EXCEPTION 'shop_happy_hours: invalid arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT s.id,
           COALESCE(
             (SELECT lp.happy_hours FROM public.loyalty_programs lp
               WHERE lp.shop_id = s.id AND lp.active_from <= p_at
               ORDER BY lp.version DESC LIMIT 1),
             (SELECT lp.happy_hours FROM public.loyalty_programs lp
               WHERE lp.shop_id = s.id ORDER BY lp.version LIMIT 1))
      FROM public.shops s
     WHERE s.id = ANY (p_shop_ids) AND s.status IN ('active', 'expiring', 'grace', 'restricted')
       AND (s.id = 'e7e1e400-0000-4000-8000-000000000003'::uuid) = (public.app_user_id() IS NOT DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid)
       AND EXISTS (SELECT 1 FROM public.loyalty_programs lp WHERE lp.shop_id = s.id);
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.shop_reward_preview(p_shop_id uuid)
RETURNS TABLE (
  version integer,
  ingot_size integer,
  main_reward text,
  milestones jsonb,
  active_from timestamptz,
  rewards_from timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT lp.version,
         lp.ingot_size,
         lp.main_reward->>'text',
         COALESCE((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'percent', (m->>'percent')::int,
                      'reward', CASE WHEN (m->>'isMystery')::boolean THEN '' ELSE m->>'reward' END,
                      'isMystery', (m->>'isMystery')::boolean
                    ) ORDER BY (m->>'percent')::int)
           FROM jsonb_array_elements(lp.milestones) AS m
         ), '[]'::jsonb),
         lp.active_from,
         lp.rewards_from
  FROM public.loyalty_programs lp
  JOIN public.shops s ON s.id = lp.shop_id
  WHERE lp.shop_id = p_shop_id
    AND s.status NOT IN ('pending', 'suspended', 'closed')
    AND (s.id = 'e7e1e400-0000-4000-8000-000000000003'::uuid) = (public.app_user_id() IS NOT DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid)
  ORDER BY lp.version
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.offer_banner_variants(p_offer_ids uuid[])
RETURNS TABLE (offer_id uuid, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_scope text := public.app_scope();
  v_user uuid := public.app_user_id();
BEGIN
  IF v_scope IS NULL OR v_scope NOT IN ('public', 'customer') THEN
    RAISE EXCEPTION 'offer_banner_variants: visitors and customers only' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_offer_ids) > 60 THEN
    RAISE EXCEPTION 'offer_banner_variants: at most 60 ids per call' USING ERRCODE = '22023';
  END IF;
  IF v_scope = 'public' THEN
    v_user := NULL;
  END IF;
  RETURN QUERY
    SELECT o.id, u.variants FROM public.offers o JOIN public.uploads u ON u.id = o.banner_upload_id
     WHERE o.id = ANY (p_offer_ids) AND o.status = 'live' AND o.audience::text <> 'private'
       AND (o.shop_id = 'e7e1e400-0000-4000-8000-000000000003'::uuid) = (v_user IS NOT DISTINCT FROM 'e7e1e400-0000-4000-8000-000000000001'::uuid)
       AND (NOT o.age_restricted
            OR (v_user IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.customer_profiles p
                             WHERE p.user_id = v_user AND p.is_adult_confirmed)))
       AND (o.audience::text = 'all'
            OR (v_user IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.memberships m
                             WHERE m.user_id = v_user AND m.shop_id = o.shop_id AND m.left_at IS NULL)));
END;
$$;--> statement-breakpoint
-- CREATE OR REPLACE of 0129's admin_overview() (owner moz_admin_overview kept): the same numbers without the review rows.
-- Of the moderation items only the harmless ones go (the rule of moderation_items_review_clean), as in the queue itself.
GRANT SELECT (shop_id) ON public.ledger_entries TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (subject_user_id, source, matched_terms, target_id) ON public.moderation_items TO moz_admin_overview;--> statement-breakpoint
GRANT SELECT (listing_id) ON public.listing_photos TO moz_admin_overview;--> statement-breakpoint
-- The same two roles as the queue (0129 listing_photos_moderation_read) and as the sections that read it.
CREATE POLICY listing_photos_admin_overview ON public.listing_photos AS PERMISSIVE FOR SELECT TO moz_admin_overview
  USING ((SELECT public.app_admin_role()) IN ('owner', 'moderator'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r text := public.app_admin_role();
  today date := (now() AT TIME ZONE 'Europe/London')::date;
  week_from timestamptz := ((today - 6)::timestamp AT TIME ZONE 'Europe/London');
  month_from timestamptz := ((today - 29)::timestamp AT TIME ZONE 'Europe/London');
  kpis jsonb;
  activity jsonb;
  regions jsonb;
  v_review_shop constant uuid := 'e7e1e400-0000-4000-8000-000000000003';
  v_review_users constant uuid[] := ARRAY['e7e1e400-0000-4000-8000-000000000001', 'e7e1e400-0000-4000-8000-000000000002']::uuid[];
BEGIN
  IF r IS NULL THEN
    RAISE EXCEPTION 'admin_overview: admins only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT jsonb_build_object(
           'shopsActive', count(*) FILTER (WHERE s.status IN ('active', 'expiring', 'grace')),
           'shopsRestricted', count(*) FILTER (WHERE s.status = 'restricted'),
           'shopsSuspended', count(*) FILTER (WHERE s.status = 'suspended'))
    INTO kpis FROM public.shops s WHERE s.id <> v_review_shop;
  kpis := kpis || jsonb_build_object(
    'members', (SELECT count(*) FROM public.customer_profiles cp JOIN public.users u ON u.id = cp.user_id
                 WHERE u.erased_at IS NULL AND u.id <> ALL (v_review_users)),
    'applicationsWaiting', (SELECT count(*) FROM public.applications a WHERE a.status = 'pending'));
  SELECT kpis || jsonb_build_object(
           'visits7d', count(*) FILTER (WHERE l.type = 'earn'),
           'gold7d', coalesce(sum(l.points) FILTER (
             WHERE l.type IN ('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')), 0))
    INTO kpis FROM public.ledger_entries l WHERE l.created_at >= week_from AND l.shop_id <> v_review_shop;
  SELECT jsonb_agg(jsonb_build_object('date', to_char(d.day, 'YYYY-MM-DD'), 'visits', coalesce(v.n, 0))
                   ORDER BY d.day)
    INTO activity
    FROM generate_series(today - 29, today, interval '1 day') AS d(day)
    LEFT JOIN (
      SELECT (l.created_at AT TIME ZONE 'Europe/London')::date AS day, count(*) AS n
        FROM public.ledger_entries l
       WHERE l.created_at >= month_from AND l.type = 'earn' AND l.shop_id <> v_review_shop
       GROUP BY 1
    ) v ON v.day = d.day::date;
  WITH areas AS (
    SELECT upper(substring(btrim(s.postcode) FROM '^([A-Za-z]{1,2})[0-9]')) AS area, count(*) AS n
      FROM public.shops s
     WHERE s.status IN ('active', 'expiring', 'grace') AND s.id <> v_review_shop
     GROUP BY 1
  ), ranked AS (
    SELECT a.area, a.n, row_number() OVER (ORDER BY a.n DESC, a.area) AS rk FROM areas a WHERE a.area IS NOT NULL
  )
  SELECT jsonb_build_object(
           'top', coalesce((SELECT jsonb_agg(jsonb_build_object('area', k.area, 'shops', k.n) ORDER BY k.rk)
                              FROM ranked k WHERE k.rk <= 10), '[]'::jsonb),
           'other', coalesce((SELECT sum(k.n) FROM ranked k WHERE k.rk > 10), 0)
                    + coalesce((SELECT sum(a.n) FROM areas a WHERE a.area IS NULL), 0))
    INTO regions;
  RETURN jsonb_build_object(
    'kpis', kpis,
    'activity', activity,
    'regions', regions,
    'plansExpiring', CASE WHEN r IN ('owner', 'finance') THEN (
      SELECT count(*) FROM public.plans p JOIN public.shops s ON s.id = p.shop_id
       WHERE p.expires_on BETWEEN today AND today + 14
         AND s.status IN ('active', 'expiring', 'grace', 'restricted')) END,
    'dataRequestsDue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d
       WHERE d.status = 'pending' AND d.due_at >= now() AND d.due_at <= now() + interval '7 days') END,
    'dataRequestsOverdue', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.data_requests d WHERE d.status = 'pending' AND d.due_at < now()) END,
    'recoveriesWaiting', CASE WHEN r IN ('owner', 'support') THEN (
      SELECT count(*) FROM public.account_recoveries ar
       WHERE ar.status = 'open' AND ar.new_email_confirmed_at IS NOT NULL) END,
    'failedJobs', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.failed_jobs f WHERE f.status = 'failed') END,
    'integrityOpen', CASE WHEN r = 'owner' THEN (
      SELECT count(*) FROM public.integrity_issues i WHERE i.resolved_at IS NULL) END,
    'fraudOpen', CASE WHEN r IN ('owner', 'support', 'moderator') THEN (
      SELECT jsonb_build_object('high', count(*) FILTER (WHERE ff.severity = 'high'),
                                'medium', count(*) FILTER (WHERE ff.severity = 'medium'),
                                'low', count(*) FILTER (WHERE ff.severity = 'low'))
        FROM public.fraud_flags ff WHERE ff.status = 'open') END,
    'moderationOpen', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_items m
       WHERE m.status = 'open'
         AND (m.subject_user_id IS NULL OR m.subject_user_id <> ALL (v_review_users)
              OR m.source NOT IN ('report', 'new_seller') OR m.matched_terms <> '{}'
              OR EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.listing_id = m.target_id))) END,
    'moderationBreached', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_items m
       WHERE m.status = 'open' AND m.sla_due_at < now()
         AND (m.subject_user_id IS NULL OR m.subject_user_id <> ALL (v_review_users)
              OR m.source NOT IN ('report', 'new_seller') OR m.matched_terms <> '{}'
              OR EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.listing_id = m.target_id))) END,
    'appealsWaiting', CASE WHEN r IN ('owner', 'moderator') THEN (
      SELECT count(*) FROM public.moderation_appeals a WHERE a.status = 'open') END);
END;
$$;--> statement-breakpoint

-- What a reviewer left behind (A5). Returns how many rows went; nothing left = no writes. The refresh makes none of these
-- kinds of row for the customer; an approved request would be the ledger's, so it stays.
-- Evidence stays too (COMPLIANCE §2), in case the code leaked: a listing with a photo, held for its words or opened by a
-- moderator (a look at the seller holds them all) keeps its pictures and its item until that is decided, for up to 30 days
-- after it ended or ran out (the ordinary retention). It runs out with the switch: no public copy of its photo, no place
-- among the next reviewer's three, and it stays ended, approved or not, unless the account renews it. Approved or
-- dismissed, the next clean takes the listing; removed, it stays its 30 days, like any removed listing. The decided item
-- and the removal's snapshot stay their 2 years either way.
CREATE OR REPLACE FUNCTION public.review_content_clean() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user constant uuid := 'e7e1e400-0000-4000-8000-000000000001';
  v_mine uuid[];
  v_keep uuid[];
  v_total integer := 0;
  n integer;
BEGIN
  DELETE FROM public.push_subscriptions WHERE user_id = v_user;
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  DELETE FROM public.feedback WHERE membership_id = 'e7e1e400-0000-4000-8000-000000000005';
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  DELETE FROM public.point_requests WHERE user_id = v_user AND status <> 'approved';
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  -- A claim takes its codes with it; a reward's code runs out by itself in minutes.
  DELETE FROM public.offer_claims WHERE membership_id = 'e7e1e400-0000-4000-8000-000000000005';
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  DELETE FROM public.saved_offers WHERE user_id = v_user;
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  DELETE FROM public.user_blocks WHERE blocker_id = v_user;
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  DELETE FROM public.listing_reveals WHERE viewer_id = v_user;
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  -- Locked before anything is judged, in a statement of its own, so that a photo saved meanwhile is seen below. One being
  -- saved or decided right now is left for the next run. That doesn't rule out a deadlock with a moderator's decision on a
  -- listing without a photo (harmless: Postgres aborts one side, and the clean runs again a minute later).
  v_mine := ARRAY(SELECT l.id FROM public.listings l WHERE l.seller_id = v_user ORDER BY l.id FOR UPDATE SKIP LOCKED);
  v_keep := ARRAY(
    SELECT l.id FROM public.listings l
     WHERE l.id = ANY (v_mine)
       AND (l.status = 'removed'
            OR (l.held_terms IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.moderation_items i
                                 WHERE i.subject_user_id = v_user AND i.target_id = l.id AND i.status = 'decided'))
            OR EXISTS (SELECT 1 FROM public.moderation_items i
                        WHERE i.subject_user_id = v_user AND i.status = 'open'
                          AND ((i.kind = 'listing' AND i.target_id = l.id
                                AND (i.source IN ('keyword', 'on_sight') OR i.matched_terms <> '{}'
                                     OR EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.listing_id = l.id)))
                               OR (i.kind = 'seller' AND i.source = 'on_sight')))));
  -- Once: the next run finds it run out. The hourly upload sweep then withdraws the photo's public copy.
  UPDATE public.listings SET expires_at = now()
   WHERE id = ANY (v_keep) AND status IN ('pending_review', 'active') AND expires_at > now();
  DELETE FROM public.listings WHERE id = ANY (v_mine) AND id <> ALL (v_keep);
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  -- Pictures no listing names any more lose their files to the upload clean-up, like any deleted listing's.
  UPDATE public.uploads u SET released_at = now()
   WHERE u.owner_user_id = v_user AND u.attached_at IS NOT NULL AND u.released_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.upload_id = u.id);
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  -- What is left open here is the review customer's own report (the seal lets nobody else report the review users) or an
  -- ordinary new seller's hold without a photo. A held word (merged into an item whatever opened it), a photo or a
  -- moderator's own item stays, and so does the item of any listing of the account that is still here.
  DELETE FROM public.moderation_items
   WHERE subject_user_id IN ('e7e1e400-0000-4000-8000-000000000001', 'e7e1e400-0000-4000-8000-000000000002')
     AND status = 'open' AND source IN ('report', 'new_seller') AND matched_terms = '{}'
     AND NOT EXISTS (SELECT 1 FROM public.listings l WHERE l.id = target_id AND l.seller_id = v_user);
  GET DIAGNOSTICS n = ROW_COUNT; v_total := v_total + n;
  RETURN v_total;
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_deletion_start;--> statement-breakpoint
ALTER FUNCTION public.review_content_refresh() OWNER TO moz_deletion_start;--> statement-breakpoint
ALTER FUNCTION public.review_content_clean() OWNER TO moz_deletion_start;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_deletion_start;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.review_listings_ensure() TO moz_deletion_start;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_content_refresh() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.review_content_clean() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.review_content_refresh() TO moz_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.review_content_clean() TO moz_worker;
