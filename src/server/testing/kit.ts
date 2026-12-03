import "server-only";
import { eq } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { KIT_KINDS } from "@/lib/kit";
import { testOwnerDb as db } from "@/server/db/client";
import { nfcTags, shops } from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import { kitFileKey } from "@/server/services/shop-kit";

/**
 * Test-only (APP_ENV=test): the worker's side of the QR & NFC kit for E2E, which runs no worker (and pdfkit never
 * loads in the web process). `storeStubKitPdfs` puts a stub PDF at each file's current key, as `pdf:kit` would;
 * the real render is covered by kit-pdf.test.ts and tests/integration/shop-kit.test.ts. `makeNfcTag` gives the
 * shop a tag as admin support would (P2-14 builds that page).
 */
export const STUB_KIT_PDF = Buffer.from("%PDF-1.7\n% Moz Rewards E2E stub kit\n%%EOF\n", "latin1");

export async function storeStubKitPdfs(shopId: string): Promise<number> {
  const [shop] = await db()
    .select({
      id: shops.id,
      shopCode: shops.shopCode,
      name: shops.name,
      tradingName: shops.tradingName,
      logoUrl: shops.logoUrl,
    })
    .from(shops)
    .where(eq(shops.id, shopId as ShopId));
  if (!shop) return 0;
  for (const kind of KIT_KINDS)
    await privateStorage.put(kitFileKey(shop, kind), STUB_KIT_PDF, "application/pdf");
  return KIT_KINDS.length;
}

export async function makeNfcTag(
  shopId: string,
): Promise<{ id: string; tagUid: string; publicId: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(7));
  bytes[0] = 0x04;
  const tagUid = Buffer.from(bytes).toString("hex").toUpperCase();
  const [row] = await db()
    .insert(nfcTags)
    .values({ shopId, tagUid })
    .returning({ id: nfcTags.id, publicId: nfcTags.publicId });
  if (!row) throw new Error("makeNfcTag: no row");
  return { ...row, tagUid };
}
