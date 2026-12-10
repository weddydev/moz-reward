import "server-only";
import { ipLimit, type LimitResult, limit, type Limiter } from "@/server/security/rate-limit";
import { clientIp, type TrustedProxy } from "@/server/security/request";

/** Per-IP limit on `/s/[code]` lookups (closes C-15): 60 per minute, fails open (a public read). */
export const LANDING_LIMIT = { max: 60, windowSec: 60 } as const;
/** Per-IP limit on the public offers pages, prefetches included (SECURITY §6): fails open. */
export const OFFERS_LIMIT = { max: 300, windowSec: 60 } as const;
/** Per-IP limit on the Market's pages, prefetches included (SECURITY §6, P4-01 plan §4): fails open. */
export const MARKET_LIMIT = { max: 300, windowSec: 60 } as const;

type LimitOptions = { trusted?: TrustedProxy; limiter?: Limiter; now?: number };

async function checkPublicPage(
  name: string,
  max: { max: number; windowSec: number },
  headers: Headers,
  opts: LimitOptions,
): Promise<LimitResult | null> {
  const spec = ipLimit(name, clientIp(headers, opts.trusted), max);
  if (!spec) return null;
  return (opts.limiter ?? limit)({
    ...spec,
    onError: "open",
    ...(opts.now === undefined ? {} : { now: opts.now }),
  });
}

/**
 * Checks the per-IP shop-lookup limit for a request. Keyed on the trusted client IP (`clientIp`: the address
 * our proxy saw, never a client-supplied header). Returns null where no per-IP limit applies (local/test
 * without a trusted proxy). Our limit is the real control; a Cloudflare free-plan rule on `/s/*` is only the
 * backstop (RUNBOOK).
 */
export const checkLandingLimit = (
  headers: Headers,
  opts: LimitOptions = {},
): Promise<LimitResult | null> => checkPublicPage("shop-lookup", LANDING_LIMIT, headers, opts);

/** The same check for `/offers` and everything under it. */
export const checkOffersLimit = (
  headers: Headers,
  opts: LimitOptions = {},
): Promise<LimitResult | null> => checkPublicPage("offers-pages", OFFERS_LIMIT, headers, opts);

/** The same check for `/market` and everything under it (P4-01). */
export const checkMarketLimit = (
  headers: Headers,
  opts: LimitOptions = {},
): Promise<LimitResult | null> => checkPublicPage("market-pages", MARKET_LIMIT, headers, opts);
