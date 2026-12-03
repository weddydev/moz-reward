import type { EditorSource } from "@/features/offers/editor-model";
import type { EditorOffer } from "@/features/offers/OfferEditor";
import type { OfferView } from "@/server/services/offers";

/** An offer as the editor starts from it (edit, or the source of a copy). */
export const editorSource = (o: OfferView): EditorSource => ({
  kind: o.kind,
  title: o.title,
  description: o.description,
  terms: o.terms,
  startsAt: o.startsAt,
  endsAt: o.endsAt,
  audience: o.audience,
  audienceSegment: o.audienceSegment,
  ageRestricted: o.ageRestricted,
  claimsPerCustomer: o.claimsPerCustomer,
  stockLimit: o.stockLimit,
  notify: o.notify,
  banner: o.banner,
});

export const editorOffer = (o: OfferView, now: Date): EditorOffer => ({
  id: o.id,
  status: o.status,
  phase: o.phase,
  started: o.status === "live" && o.startsAt !== null && Date.parse(o.startsAt) <= now.getTime(),
  claimedCount: o.claimedCount,
});

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
