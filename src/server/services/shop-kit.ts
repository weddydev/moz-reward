import "server-only";
import { createHash } from "node:crypto";
import { KIT_FILENAMES, KIT_KINDS, type KitFileState, type KitKind } from "@/lib/kit";
import { londonDate } from "@/lib/time";
import { publicScope, type ShopScope, type ShopReadScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { presignKitDownload, privateStorage } from "@/server/integrations/storage";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  markReplacementRequested,
  openReplacementTask,
  readShopTags,
  recordNfcArrival,
  type ShopTag,
} from "@/server/repos/nfc-tags";
import { type KitShop, readKitShop } from "@/server/repos/shops";
import { limiterRedis } from "@/server/security/rate-limit";
import { audit } from "@/server/services/audit";
import { assertPlanAllows } from "@/server/services/plan-guard";
import { shopEntryUrl } from "@/server/services/shop-qr";

/**
 * The QR & NFC kit (P2-06, PRODUCT §14) for a shop's team (owner and staff; the replacement request is the
 * owner's):
 * - files: the worker renders the A5 poster and table tent (`pdf:kit`, kit-pdf-job.ts) into the private bucket
 *   at `kits/<shopId>/<kind>-<hash>.pdf`. The hash covers everything printed (design version, kind, name, code,
 *   QR URL on this environment's domain, logo URL), so a rename or a new logo makes a new file and the page asks
 *   for it; an unchanged shop reuses the one it has.
 * - download: the route re-checks the caller's shop role, then redirects to a presigned GET for that one key
 *   (KIT_DOWNLOAD_EXPIRES_S, attachment, no-store): a short-lived URL scoped to the shop's own file.
 * - NFC: the shop's current tags with their status and the last `src=nfc` arrival; the owner's replacement
 *   request opens one admin task per tag (a second request answers "already requested").
 */

/** Bump when the kit design changes: every shop's files are then rendered again on their next visit. */
export const KIT_DESIGN_VERSION = 1;
/** One render request per shop, kind and content per 10 minutes (the job takes seconds; a broken one isn't hammered). */
export const KIT_REQUEST_EVERY_SEC = 600;
/** The arrival stamp's Redis marker outlives the UK day it marks (a clock edge never writes twice). */
const ARRIVAL_MARK_SEC = 2 * 24 * 60 * 60;

const NFC_ARRIVAL_SCOPE = publicScope(
  "a visitor's landing that arrived with src=nfc stamps the shop's tags with today's date (record_nfc_arrival)",
);

/** The name the kit prints: the trading name the shop shows customers, else its name. */
export const kitDisplayName = (shop: Pick<KitShop, "name" | "tradingName">): string =>
  shop.tradingName?.trim() || shop.name;

/** The private bucket key for a kit file with this shop's current content. */
export function kitFileKey(shop: KitShop, kind: KitKind, appUrl = env().APP_URL): string {
  const qrUrl = shopEntryUrl(shop.shopCode, "qr", appUrl);
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        KIT_DESIGN_VERSION,
        kind,
        kitDisplayName(shop),
        shop.shopCode,
        qrUrl,
        shop.logoUrl,
      ]),
    )
    .digest("hex")
    .slice(0, 20);
  return `kits/${shop.id}/${kind}-${hash}.pdf`;
}

async function requireShop(scope: ShopReadScope): Promise<KitShop> {
  const shop = await readKitShop(scope);
  if (!shop) throw new AppError("NOT_FOUND");
  return shop;
}

async function fileState(key: string): Promise<KitFileState> {
  try {
    return (await privateStorage.exists(key)) ? "ready" : "preparing";
  } catch (err) {
    log().warn({ err }, "kit file check failed: shown as being prepared");
    return "preparing";
  }
}

export type KitFiles = Record<KitKind, KitFileState>;

async function filesOf(shop: KitShop): Promise<KitFiles> {
  const [poster, tent] = await Promise.all([
    fileState(kitFileKey(shop, "poster")),
    fileState(kitFileKey(shop, "tent")),
  ]);
  return { poster, tent };
}

export type KitPage = {
  shopName: string;
  shopCode: string;
  /** The URL every NFC tag carries (a plain NDEF URL record). */
  nfcUrl: string;
  files: KitFiles;
  tags: ShopTag[];
  canRequestReplacement: boolean;
};

export async function readKitPage(scope: ShopReadScope): Promise<KitPage> {
  const shop = await requireShop(scope);
  const [files, tags] = await Promise.all([filesOf(shop), readShopTags(scope)]);
  return {
    shopName: kitDisplayName(shop),
    shopCode: shop.shopCode,
    nfcUrl: shopEntryUrl(shop.shopCode, "nfc"),
    files,
    tags,
    canRequestReplacement: scope.kind === "shop" && scope.role === "owner",
  };
}

/**
 * Asks the worker for each kit file the shop doesn't have yet (at most once per KIT_REQUEST_EVERY_SEC per file;
 * with Redis unreachable nothing is written and the page keeps saying "being prepared"). The job runs under the
 * caller's scope. Returns each file's state.
 */
export async function prepareKitFiles(scope: ShopScope): Promise<KitFiles> {
  const shop = await requireShop(scope);
  const files = await filesOf(shop);
  for (const kind of KIT_KINDS) {
    if (files[kind] === "ready") continue;
    const key = kitFileKey(shop, kind);
    let first = false;
    try {
      first =
        (await limiterRedis().set(
          `${env().REDIS_KEY_PREFIX}kit-pdf:${key}`,
          "1",
          "EX",
          KIT_REQUEST_EVERY_SEC,
          "NX",
        )) === "OK";
    } catch (err) {
      log().warn({ err, shopId: shop.id, kind }, "kit pdf request skipped: redis unavailable");
      continue;
    }
    if (!first) continue;
    await transaction(scope, (tx) => writeOutbox(scope, tx, "pdf", "kit", { kind }));
    log().info({ shopId: shop.id, kind }, "kit pdf requested");
  }
  return files;
}

/** A short-lived signed URL for the shop's current kit file, or null while it is being prepared. */
export async function kitDownloadUrl(scope: ShopScope, kind: KitKind): Promise<string | null> {
  const shop = await requireShop(scope);
  const key = kitFileKey(shop, kind);
  if (!(await privateStorage.exists(key))) return null;
  return presignKitDownload(key, KIT_FILENAMES[kind]);
}

export type ReplacementResult = "requested" | "already-requested";

/**
 * The owner asks for a new NFC tag: the tag moves to `replacement_requested` and one admin task opens, audited,
 * in one transaction. A tag already requested or sent answers "already-requested"; a tag that isn't one of the
 * shop's current tags is NOT_FOUND.
 */
export async function requestTagReplacement(
  scope: ShopScope,
  tagId: string,
  ip: string,
): Promise<ReplacementResult> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  return transaction(scope, async (tx) => {
    await assertPlanAllows(scope, tx, "dashboard-edit"); // P2-10: read-only while restricted
    if (await markReplacementRequested(scope, tagId, tx)) {
      const taskId = await openReplacementTask(scope, tagId, tx);
      await audit(tx, {
        actor: scope,
        action: "nfc_tag.replacement_requested",
        entity: "nfc_tag",
        entityId: tagId,
        meta: { taskId },
        ip,
      });
      return "requested";
    }
    const tags = await readShopTags(scope, tx);
    if (!tags.some((t) => t.id === tagId)) throw new AppError("NOT_FOUND");
    return "already-requested";
  });
}

/**
 * The landing page saw a visit arrive with `src=nfc`: stamps today's UK date on the shop's current tags, at most
 * once per shop per day (a Redis marker; with Redis unreachable nothing is written, so a flood never reaches the
 * database). Never throws: the visitor's page doesn't depend on it.
 */
export async function noteNfcArrival(shopId: string, now = new Date()): Promise<void> {
  try {
    const marker = `${env().REDIS_KEY_PREFIX}nfc-arrival:${shopId}:${londonDate(now)}`;
    const first = (await limiterRedis().set(marker, "1", "EX", ARRIVAL_MARK_SEC, "NX")) === "OK";
    if (!first) return;
    await recordNfcArrival(NFC_ARRIVAL_SCOPE, shopId);
  } catch (err) {
    log().warn({ err, shopId }, "nfc arrival not recorded");
  }
}
