-- P3-01 private feedback (PRODUCT §7; COMPLIANCE §1; DECISIONS 4 Dec):
-- * feedback: a customer inserts and reads their own, for their own current membership. No app role updates or deletes
--   it, so a shop can't hide it. The shop's read policy comes with the inbox (P3-03).
-- * private_offer_flags: written by the send job (moz_worker) only; the moderation queue (P4-04) reads it.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"stars" smallint NOT NULL,
	"chips" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"receipt_id" uuid,
	"idempotency_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_stars" CHECK ("feedback"."stars" BETWEEN 1 AND 5),
	CONSTRAINT "feedback_note" CHECK ("feedback"."note" IS NULL OR char_length("feedback"."note") BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "private_offer_flags" (
	"offer_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_offer_flags_offer_id_membership_id_pk" PRIMARY KEY("offer_id","membership_id")
);
--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offer_flags" ADD CONSTRAINT "private_offer_flags_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_offer_flags" ADD CONSTRAINT "private_offer_flags_recipient_fk" FOREIGN KEY ("offer_id","membership_id") REFERENCES "public"."private_offers"("offer_id","membership_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_member_key_uq" ON "feedback" USING btree ("membership_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "feedback_shop_created_idx" ON "feedback" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_membership_created_idx" ON "feedback" USING btree ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_created_idx" ON "feedback" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "feedback_receipt_idx" ON "feedback" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "private_offer_flags_shop_created_idx" ON "private_offer_flags" USING btree ("shop_id","created_at");--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON feedback, private_offer_flags FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON feedback, private_offer_flags FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON feedback TO moz_app;--> statement-breakpoint
GRANT SELECT ON private_offer_flags TO moz_app;--> statement-breakpoint
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE feedback FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offer_flags ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE private_offer_flags FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY feedback_own_read ON feedback AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer'
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = feedback.membership_id
                       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
-- Stamped by the database; a receipt must be this membership's own.
CREATE POLICY feedback_own_insert ON feedback AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND created_at = now()
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.id = feedback.membership_id
                       AND m.shop_id = feedback.shop_id AND m.user_id = (SELECT app_user_id())
                       AND m.left_at IS NULL)
         AND (receipt_id IS NULL
              OR EXISTS (SELECT 1 FROM receipts r WHERE r.id = feedback.receipt_id
                           AND r.membership_id = feedback.membership_id)));--> statement-breakpoint
CREATE POLICY private_offer_flags_admin_read ON private_offer_flags AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_admin_role()) IN ('owner', 'moderator'));
