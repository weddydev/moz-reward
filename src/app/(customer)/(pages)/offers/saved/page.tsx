import { MyOffersPage } from "@/features/offer-claims/MyOffersPage";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { loadMyOffers } from "@/server/services/own-offers";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Saved offers" };

/** The customer's private offers, claims and saved offers (P3-06, PRODUCT §8). */
export default async function SavedOffersRoute(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/offers/saved");
  const viewer = await requireCustomer(principal);
  const now = new Date();
  return <MyOffersPage offers={await loadMyOffers(viewer, now)} now={now} />;
}
