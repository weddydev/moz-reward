import "server-only";
import {
  CARD_TEXT_MAX,
  cardFileName,
  parseCardKind,
  parseCardSize,
  type ShareCardInput,
  type ShareCardKind,
  shareCardInput,
} from "@/lib/share-cards";
import { assertReviewMay } from "@/server/auth/review-actions";
import { requireCustomer } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { CustomerScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { readOwnRecap } from "@/server/repos/recaps";
import { readOwnRewardCardSource } from "@/server/repos/share-cards";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { cardCacheKey } from "@/server/share-cards/key";
import { renderCardPng } from "@/server/share-cards/render";
import { renderGate } from "@/server/share-cards/render-gate";
import { errorResponse } from "./receipt-download";

/**
 * `GET /api/me/share-cards/<kind>/<subject>?size=portrait|story` (P3-12; PRODUCT §11, SECURITY §7): a share card of
 * the signed-in customer's own reward (`reward`, `ingot`: subject = the reward's id) or recap (`recap`: subject =
 * `YYYY-MM`), as a PNG.
 *
 * Order: per-IP limit → sign-in → per-user limit → parse → scoped read → cache key → 304 or render. Signed out →
 * 401 before anything is read. A bad kind, size or subject, another customer's reward or recap, or one that doesn't
 * exist → the same 404 (nothing tells them apart). An ingot card needs a `main` reward (the ingot it filled).
 *
 * Caching: the ETag is the card's content hash (design version + size + render input, which holds no personal
 * data), and `Cache-Control: private, no-cache`: the browser keeps the PNG but asks again each time, so a matching
 * `If-None-Match` gets a 304 without a render, and a second account on the same browser never sees the first
 * account's copy without the server checking whose it is (DECISIONS 7 Dec "P3-12 step C"). Limits fail open, as
 * for receipts: an authenticated read of the caller's own data; the render itself is capped per process whatever
 * Redis says (`rendersAtOnce`: past it, 503 + Retry-After, never a queue; a 304 needs no slot; P3-14, L4).
 */
export const SHARE_CARD_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
  /** Renders at once per web process (P3-D close security L4): the bound that holds when Redis is down. */
  rendersAtOnce: 2,
  /** Seconds a refused render is told to wait (`Retry-After`). */
  busyRetryAfterSec: 2,
} as const;

/** The process's render slots (exported for the route test, which fills them). */
export const shareCardRenders = renderGate(SHARE_CARD_LIMITS.rendersAtOnce);

const busy = (): Response =>
  Response.json(
    {
      error: {
        code: "UNAVAILABLE",
        message: "We're making a lot of cards right now. Please try again.",
      },
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store",
        "Retry-After": String(SHARE_CARD_LIMITS.busyRetryAfterSec),
      },
    },
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that card." } },
    { status: 404, headers: { "Cache-Control": "private, no-store" } },
  );

const fit = (s: string): string => Array.from(s).slice(0, CARD_TEXT_MAX).join("");

/** The render input for the caller's own subject, or null (not theirs, doesn't exist, wrong kind of reward). */
async function ownCardInput(
  scope: CustomerScope,
  kind: ShareCardKind,
  subject: string,
): Promise<ShareCardInput | null> {
  if (kind === "recap") {
    if (!MONTH.test(subject)) return null;
    const recap = await readOwnRecap(scope, subject);
    return recap
      ? shareCardInput("recap", { ...recap, favouriteShopName: fit(recap.favouriteShopName) })
      : null;
  }
  if (!UUID.test(subject)) return null;
  const reward = await readOwnRewardCardSource(scope, subject);
  if (!reward) return null;
  if (kind === "ingot") {
    if (reward.kind !== "main") return null;
    return shareCardInput("ingot", {
      shopName: fit(reward.shopName),
      ingotNumber: reward.ingotNumber,
    });
  }
  return shareCardInput("reward", { shopName: fit(reward.shopName), label: fit(reward.label) });
}

/** `If-None-Match` holds this ETag (a list, or `*`; weak forms compare equal). */
function matches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}

export async function shareCardResponse(
  request: Request,
  rawKind: string,
  subject: string,
): Promise<Response> {
  try {
    const ip = ipLimit("share-card", clientIp(request.headers), SHARE_CARD_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const principal = await currentPrincipal();
    assertReviewMay(principal, "me.share-card");
    const scope = await requireCustomer(principal);
    const perUser = await limit({
      key: userKey("share-card", scope.userId),
      ...SHARE_CARD_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);

    const kind = parseCardKind(rawKind);
    const size = parseCardSize(new URL(request.url).searchParams.get("size"));
    if (!kind || !size) return notFound();
    const input = await ownCardInput(scope, kind, subject);
    if (!input) return notFound();

    const etag = `"${cardCacheKey(input, size)}"`;
    const cacheHeaders = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": FILE_CSP,
    };
    if (matches(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: cacheHeaders });
    }
    const started = performance.now();
    const png = await shareCardRenders.run(() => renderCardPng(input, size));
    if (!png) return busy();
    log().info(
      { kind, size, ms: Math.round(performance.now() - started), bytes: png.byteLength },
      "share card rendered",
    );
    return new Response(png, {
      status: 200,
      headers: {
        ...cacheHeaders,
        "Content-Type": "image/png",
        "Content-Length": String(png.byteLength),
        "Content-Disposition": `inline; filename="${cardFileName(kind, size)}"`,
      },
    });
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
