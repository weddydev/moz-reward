import { OfferEditor } from "@/features/offers/OfferEditor";
import { gateShopRoute } from "@/server/portal/gate";
import { readSetting } from "@/server/services/content-settings";
import { loadOfferEditor } from "@/server/services/offers";
import { readPlanView } from "@/server/services/plan-guard";
import { editorSource, UUID } from "../editor-props";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "New offer" };

/**
 * Create an offer or a Daily Drop (P3-04, DESIGN §15 screen 17). `?from=<id>` opens a copy of one of the shop's
 * offers (the Re-post of yesterday's Drop), banner included; publishing it runs every rule again. Staff without
 * "Can manage offers" and an admin's view see the form locked with the reason; the actions refuse them anyway.
 */
export default async function NewOfferPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/offers/new");
  const { from } = await searchParams;
  const fromId = typeof from === "string" && UUID.test(from) ? from.toLowerCase() : null;
  const now = new Date();
  const [editor, planView, bannerTexts] = await Promise.all([
    loadOfferEditor(scope, fromId, now),
    readPlanView(scope, now),
    readSetting("banner_template_texts"),
  ]);
  // A removed offer is never copied; an unknown id opens an empty form.
  const source = editor.offer && editor.offer.status !== "removed" ? editor.offer : null;
  return (
    <OfferEditor
      shopId={shopId}
      shop={editor.shop}
      country={editor.country}
      bannerTexts={bannerTexts}
      offer={null}
      source={source ? editorSource(source) : null}
      nowIso={now.toISOString()}
      canManage={editor.canManage}
      dropTakenToday={editor.dropTakenToday}
      locks={{ offer: planView?.locks.offer ?? null, drop: planView?.locks.drop ?? null }}
    />
  );
}
