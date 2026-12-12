-- fix-qa-1212 Visitor 3: a shop's social links (Instagram, Facebook, TikTok, WhatsApp, X, website), edited by the owner
-- in Settings and shown as icons on the shop's page. `src/lib/social-links.ts` writes only canonical https links on
-- each network's own host and re-checks them on read. A new column with a constant default is metadata-only; the
-- CHECK (an object, at most ~2 KB) is added NOT VALID (every existing row holds `{}`) and validated later (FOLLOWUPS).
-- contract: none needed (a new column with a default and a new constraint; nothing removed).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "social_links" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_social_links_shape" CHECK (jsonb_typeof("shops"."social_links") = 'object' AND octet_length("shops"."social_links"::text) <= 2000) NOT VALID;
