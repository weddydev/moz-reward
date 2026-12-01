import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { KitKind } from "@/lib/kit";
import type { TenantScope } from "@/server/authz/scope";
import { publicImageKey } from "@/server/images/cdn";
import { printPngInThread } from "@/server/images/thread";
import { privateStorage, storage } from "@/server/integrations/storage";
import { log } from "@/server/log";
import { type KitShop, readKitShop } from "@/server/repos/shops";
import { kitDisplayName, kitFileKey } from "@/server/services/shop-kit";
import { shopEntryUrl } from "@/server/services/shop-qr";
import { renderKitPdf } from "./kit-pdf";

export type KitPdfResult =
  | { kind: KitKind; bytes: number; removed: number }
  | { kind: KitKind; skipped: "not-a-shop" | "not-visible" | "exists" };

/** A demo shop's logo (seeded as a file under public/, P0-16): fixed shape only, no path tricks. */
const DEMO_LOGO = /^\/demo\/shops\/[a-z0-9-]+-logo\.(?:jpg|png|webp)$/;

/**
 * The shop's logo as the kit's square PNG, or null for the gold monogram: no logo yet (a new one is still being
 * processed: `logoUrl` changes only once it is ready), a logo that isn't this shop's own file, or one that fails
 * to load or decode (logged; the kit still prints).
 */
export async function kitLogoPng(shop: KitShop): Promise<Buffer | null> {
  const url = shop.logoUrl;
  if (!url) return null;
  try {
    let bytes: Buffer | null = null;
    const key = publicImageKey(url);
    if (key?.startsWith(`public/shops/${shop.id}/`)) {
      bytes = (await storage.get(key))?.body ?? null;
    } else if (DEMO_LOGO.test(url)) {
      bytes = await readFile(join(process.cwd(), "public", url));
    }
    if (!bytes) {
      log().warn({ shopId: shop.id }, "kit logo not found: printing the monogram");
      return null;
    }
    return await printPngInThread(bytes);
  } catch (err) {
    log().warn(
      { shopId: shop.id, err: err instanceof Error ? err.name : "Error" },
      "kit logo unusable: printing the monogram",
    );
    return null;
  }
}

/**
 * `pdf:kit` (P2-06, PRODUCT §14): renders one kit file for the producer's shop into the private bucket, then
 * removes that kind's older files (a rename or a new logo made them stale). Runs under the scope that asked (the
 * shop's owner or staff); a scope that no longer sees the shop ends the job without a retry. Idempotent: a file
 * already at the current key is left alone.
 */
export async function renderKitJob(
  { kind }: { kind: KitKind },
  scope: TenantScope,
): Promise<KitPdfResult> {
  if (scope.kind !== "shop") return { kind, skipped: "not-a-shop" };
  const shop = await readKitShop(scope);
  if (!shop) {
    log().info({ shopId: scope.shopId, kind }, "kit pdf skipped: shop not visible to its producer");
    return { kind, skipped: "not-visible" };
  }
  const key = kitFileKey(shop, kind);
  if (await privateStorage.exists(key)) return { kind, skipped: "exists" };
  const pdf = await renderKitPdf({
    kind,
    shopName: kitDisplayName(shop),
    shopCode: shop.shopCode,
    qrUrl: shopEntryUrl(shop.shopCode, "qr"),
    logoPng: await kitLogoPng(shop),
    createdAt: new Date(),
  });
  await privateStorage.put(key, pdf, "application/pdf");
  let removed = 0;
  for (const old of await privateStorage.list(`kits/${shop.id}/`)) {
    if (old === key || !old.startsWith(`kits/${shop.id}/${kind}-`)) continue;
    await privateStorage.delete(old);
    removed += 1;
  }
  log().info({ shopId: shop.id, kind, bytes: pdf.length, removed }, "kit pdf rendered");
  return { kind, bytes: pdf.length, removed };
}
