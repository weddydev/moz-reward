-- P3-C close, security review S1 (P3-08; COMPLIANCE §3, the 2-per-week cap "whatever the caller"): neither
-- announcements_guard nor offer_notices_guard bounded a new row's send_at, so a moz_app insert with a past send_at
-- counted in a window already closed and the minute sweep sent it at once. A new notice's send time is now (2 minutes'
-- grace for the request's own clock) or later. The 30-day ceiling stays in the services: they take an injected clock
-- that tests set ahead of the database's, and a later time never gets past the cap (DECISIONS 6 Dec "P3-C close S1").
-- contract: none needed (a new function and two triggers).
CREATE FUNCTION public.notice_send_at_floor() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_app' AND NEW.send_at < now() - interval '2 minutes' THEN
    RAISE EXCEPTION '%: a new notice''s send time is never in the past', TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.notice_send_at_floor() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER announcements_send_at_floor BEFORE INSERT ON announcements
  FOR EACH ROW EXECUTE FUNCTION public.notice_send_at_floor();--> statement-breakpoint
CREATE TRIGGER offer_notices_send_at_floor BEFORE INSERT ON offer_notices
  FOR EACH ROW EXECUTE FUNCTION public.notice_send_at_floor();
