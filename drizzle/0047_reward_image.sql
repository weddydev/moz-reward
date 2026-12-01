-- P2-05 step C4 (C-61, PRODUCT §6 "main_reward: text + optional image"; DECISIONS "P2-05 upload rows"): the loyalty
-- main reward's optional picture. A programme version names the shop's `reward` upload it shows
-- (`main_reward_upload_id`, composite key: an image of one shop can never be another's) and the storage key of the
-- WebP variant it displays (`main_reward.imageKey`). Walls:
-- * loyalty_programs_reward_image_pair: both set or both unset (every term non-null: a NULL CHECK would pass).
-- * loyalty_programs_reward_guard (insert by moz_app, owner only by RLS): the upload is this shop's `reward` image,
--   processed (`ready`), attached and never released or discarded, and `imageKey` is one of its own variants. A
--   request can't name a free-form key or another purpose's image. Versions are immutable (0024), so the picture
--   only changes with a new version, i.e. through the rewards change and its 14 days' notice.
-- * uploads_guard: the web may now also attach a ready `reward` upload processed within the last 20 hours (the
--   sweep deletes never-attached images after 24 h, so a save can never attach one whose files are going).
--   Attached reward images are never released (programme versions keep them).
-- The FK and CHECK are added NOT VALID and validated here: every existing row has a NULL upload and no imageKey,
-- and the backup restore check refuses an unvalidated key (infra/backup/checks.sql §3).
-- contract: CREATE OR REPLACE of uploads_guard (same signature; one more allowed attach, all else unchanged); the
-- new column is nullable with no default (metadata only); nothing dropped.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "loyalty_programs" ADD COLUMN "main_reward_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "loyalty_programs" ADD CONSTRAINT "loyalty_programs_reward_upload_fk" FOREIGN KEY ("main_reward_upload_id","shop_id") REFERENCES "public"."uploads"("id","shop_id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "loyalty_programs" ADD CONSTRAINT "loyalty_programs_reward_image_pair" CHECK (("loyalty_programs"."main_reward_upload_id" IS NULL AND NOT ("loyalty_programs"."main_reward" ? 'imageKey')) OR ("loyalty_programs"."main_reward_upload_id" IS NOT NULL AND ("loyalty_programs"."main_reward" ? 'imageKey') AND jsonb_typeof("loyalty_programs"."main_reward"->'imageKey') = 'string')) NOT VALID;--> statement-breakpoint
ALTER TABLE "loyalty_programs" VALIDATE CONSTRAINT "loyalty_programs_reward_upload_fk";--> statement-breakpoint
ALTER TABLE "loyalty_programs" VALIDATE CONSTRAINT "loyalty_programs_reward_image_pair";--> statement-breakpoint

-- ── loyalty_programs: a version's picture is this shop's attached reward image ──────────────────────────────
CREATE OR REPLACE FUNCTION public.loyalty_programs_reward_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user <> 'moz_app' OR NEW.main_reward_upload_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.uploads u
       WHERE u.id = NEW.main_reward_upload_id AND u.shop_id = NEW.shop_id AND u.purpose = 'reward'
         AND u.status = 'ready' AND u.attached_at IS NOT NULL AND u.released_at IS NULL
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(u.variants) v
                     WHERE v->>'key' = NEW.main_reward->>'imageKey')) THEN
    RAISE EXCEPTION 'loyalty_programs: the reward picture must be this shop''s attached reward image'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.loyalty_programs_reward_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER loyalty_programs_reward_guard BEFORE INSERT ON loyalty_programs
  FOR EACH ROW EXECUTE FUNCTION public.loyalty_programs_reward_guard();--> statement-breakpoint

-- ── uploads: the programme save attaches its reward image (owner only, by the uploads RLS) ──────────────────
CREATE OR REPLACE FUNCTION public.uploads_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  web_columns CONSTANT text[] := ARRAY['status', 'etag', 'submitted_at', 'attached_at', 'released_at', 'updated_at'];
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'issued' OR NEW.created_at <> now()
       OR NEW.expires_at <= now() OR NEW.expires_at > now() + interval '10 minutes' THEN
      RAISE EXCEPTION 'uploads: a request may only issue a fresh upload'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - web_columns) IS DISTINCT FROM (to_jsonb(OLD) - web_columns) THEN
    RAISE EXCEPTION 'uploads: a request may not change these columns'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.status, NEW.etag, NEW.submitted_at) IS DISTINCT FROM (OLD.status, OLD.etag, OLD.submitted_at)
     AND NOT (OLD.status = 'issued' AND NEW.status = 'submitted' AND NEW.etag IS NOT NULL
              AND NEW.submitted_at = now() AND now() < OLD.expires_at + interval '1 hour') THEN
    RAISE EXCEPTION 'uploads: only an issued upload can be submitted, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.attached_at IS DISTINCT FROM OLD.attached_at
     AND NOT (OLD.attached_at IS NULL AND NEW.attached_at = now()
              AND ((NEW.purpose = 'receipt' AND NEW.status IN ('submitted', 'ready'))
                   OR (NEW.purpose = 'reward' AND NEW.status = 'ready' AND NEW.released_at IS NULL
                       AND NEW.processed_at > now() - interval '20 hours'))) THEN
    RAISE EXCEPTION 'uploads: a request may only attach a submitted receipt photo or a fresh reward image, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.released_at IS DISTINCT FROM OLD.released_at
     AND NOT (OLD.released_at IS NULL AND NEW.released_at = now() AND NEW.purpose IN ('logo', 'cover', 'gallery')
              AND NOT EXISTS (SELECT 1 FROM public.shop_gallery g WHERE g.upload_id = NEW.id)
              AND NOT EXISTS (SELECT 1 FROM public.shops s
                              WHERE s.id = NEW.shop_id
                                AND (s.logo_upload_id = NEW.id OR s.cover_upload_id = NEW.id))) THEN
    RAISE EXCEPTION 'uploads: a request may only release a shop photo no longer in use'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
