-- P3-C close, security review S2 (P3-08; COMPLIANCE §7: age-restricted content stays hidden from members who haven't
-- confirmed they're 18+): an announcement's text reached declared 13–17 members unless it linked an 18+ offer. The
-- owner now picks "18+ only" (DECISIONS 6 Dec "P3-C close S2"); a linked 18+ offer always turns it on (set here, so
-- no caller can leave it off), and it never changes after the insert (moz_worker can update every column).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "announcements" ADD COLUMN "adults_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE FUNCTION public.announcements_adults_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Nested, never one AND (KI-205).
    IF NEW.offer_id IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.offers o WHERE o.id = NEW.offer_id AND o.age_restricted) THEN
        NEW.adults_only := true;
      END IF;
    END IF;
  ELSIF NEW.adults_only IS DISTINCT FROM OLD.adults_only THEN
    RAISE EXCEPTION 'announcements: an announcement''s 18+ choice never changes'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.announcements_adults_only() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER announcements_adults_only BEFORE INSERT OR UPDATE ON announcements
  FOR EACH ROW EXECUTE FUNCTION public.announcements_adults_only();
