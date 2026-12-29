import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { isTagPublicId } from "@/lib/nfc-tag";
import { publicScope } from "@/server/authz/scope";
import { closeToVisitors } from "@/server/portal/closed";
import { resolveTagShopCode } from "@/server/repos/nfc-tags";
import { shopEntryUrl } from "@/server/services/shop-qr";
import type { Metadata } from "next";

/**
 * An NFC tag's URL `/t/<id>` (P2-14, docs/phases/P2-14-plan.md §1): lands on the tag's shop page as an NFC visit
 * (`/s/<code>?src=nfc`, which shows a suspended or closed shop's notice). A replaced tag still lands on its shop.
 * An unknown or malformed ID is the designed 404, with no hint of any shop; a malformed one never reaches the
 * database. The proxy has already applied the per-IP shop-lookup limit and `Cache-Control: private, no-store`.
 */
type Params = Promise<{ id: string }>;

const TAG_SCOPE = publicScope("an NFC tag URL is resolved to its shop's landing page");

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function TagLandingPage({ params }: { params: Params }): Promise<never> {
  await connection();
  const { id } = await params;
  await closeToVisitors(`/t/${id}`); // W3: before the lookup, its redirect names the shop
  const code = isTagPublicId(id) ? await resolveTagShopCode(TAG_SCOPE, id) : null;
  if (!code) notFound();
  const target = new URL(shopEntryUrl(code, "nfc"));
  redirect(`${target.pathname}${target.search}`);
}
