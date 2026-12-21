import { notFound } from "next/navigation";
import { OfferEditor } from "@/features/offers/OfferEditor";
import { gateShopRoute } from "@/server/portal/gate";
import { readSetting } from "@/server/services/content-settings";
import { loadOfferEditor } from "@/server/services/offers";
import { readPlanView } from "@/server/services/plan-guard";
import { editorOffer, editorSource, UUID } from "../editor-props";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offer" };

/**
 * One of the shop's offers (P3-04, screen 17): a draft is edited and published, a live offer edited within the
 * live-edit rules or ended early, an ended one read. Another shop's id (or none) is a 404: the read is scoped to
 * the session's shop and RLS repeats it.
 */
export default async function OfferPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/offers/[id]");
  const { id: raw } = await params;
  if (!UUID.test(raw)) notFound();
  const now = new Date();
  const [editor, planView, bannerTexts] = await Promise.all([
    loadOfferEditor(scope, raw.toLowerCase(), now),
    readPlanView(scope, now),
    readSetting("banner_template_texts"),
  ]);
  if (!editor.offer) notFound();
  return (
    <OfferEditor
      key={editor.offer.id}
      shopId={shopId}
      shop={editor.shop}
      country={editor.country}
      bannerTexts={bannerTexts}
      offer={editorOffer(editor.offer, now)}
      source={editorSource(editor.offer)}
      nowIso={now.toISOString()}
      canManage={editor.canManage}
      dropTakenToday={editor.dropTakenToday}
      locks={{ offer: planView?.locks.offer ?? null, drop: planView?.locks.drop ?? null }}
      noticeLine={editor.noticeLine}
    />
  );
}
