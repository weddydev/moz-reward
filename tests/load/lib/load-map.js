// The load seed's fixed id pattern, in plain JS for k6 and the Node load tools (P2-16 step I). Twin of
// src/server/db/load-seed.ts (`loadId`, `loadCode`, `loadShopStatus`, customer g → shop g % 200); the unit test
// scripts/lib/load-map.test.ts holds the two together. No k6 or Node imports: both runtimes load this file.

export const LOAD_ID_PREFIX = "10ad5eed-";
export const SHOPS = 200;
/** The one active shop the scan and dashboard traffic goes to; every load staff member works here. */
export const SCAN_SHOP_INDEX = 0;
/** "Request points" a member may send a shop per UK day (src/server/services/point-requests.ts DAILY_REQUEST_CAP). */
export const REQUESTS_PER_DAY = 5;
/** Scan-shop customers kept for sse-hold's delivery probes (k6 leaves them alone): 40 × 5 requests = 200 probes. */
export const DEFAULT_PROBES = 40;

const KIND = { shop: "0000", customer: "0001", staff: "0002" };
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CUSTOMER_RE = /^10ad5eed-0001-7000-8000-([0-9a-f]{12})$/;

/** @param {"shop" | "customer" | "staff"} kind @param {number} index */
export function loadIdOf(kind, index) {
  return `${LOAD_ID_PREFIX}${KIND[kind]}-7000-8000-${index.toString(16).padStart(12, "0")}`;
}

/** `ZZ` + four code characters: a load shop's code (and a load customer's member ID). @param {number} index */
export function loadCodeOf(index) {
  let n = index;
  let out = "";
  for (let i = 0; i < 4; i++) {
    out = ALPHABET.charAt(n % 30) + out;
    n = Math.floor(n / 30);
  }
  return `ZZ${out}`;
}

/** 15 in every 20 load shops are active; the rest sit in the other plan states (seed `loadShopStatus`). */
export function shopIsActive(index) {
  return index % 20 < 15;
}

/** The seed index of a load customer's user id, or null for anything else. @param {string} userId */
export function customerIndex(userId) {
  const m = CUSTOMER_RE.exec(String(userId));
  return m ? parseInt(m[1], 16) : null;
}

/** The load shop a load customer belongs to (one membership each, customer g in shop g % 200), or null. */
export function customerShop(userId) {
  const g = customerIndex(userId);
  if (g === null) return null;
  const index = g % SHOPS;
  return { index, shopId: loadIdOf("shop", index), shopCode: loadCodeOf(index) };
}

/**
 * The scan shop's customers among `userIds`, split so no two kinds of traffic fight over one member (one open
 * request per member; a scan award refuses a member with a request waiting): the first `probes` for the SSE
 * delivery probes, then alternately scan targets and request/approve customers. Those two kinds also claim the shop's
 * load offers (`load-seed offers`): a claim touches neither a request nor a scan.
 * @param {string[]} userIds @param {number} probes
 */
export function scanShopRoles(userIds, probes) {
  const mine = userIds.filter((u) => {
    const s = customerShop(u);
    return s !== null && s.index === SCAN_SHOP_INDEX;
  });
  const rest = mine.slice(probes);
  return {
    probe: mine.slice(0, probes),
    scan: rest.filter((_, i) => i % 2 === 0),
    request: rest.filter((_, i) => i % 2 === 1),
    claim: rest,
  };
}

/**
 * The `Cookie` header for one session from the token file (`load-seed sessions` writes `cookieName` once and each
 * session's encoded value). A missing or odd cookie name is refused, never guessed.
 * @param {{ cookieName?: string }} tokens @param {string} value
 */
export function cookieHeader(tokens, value) {
  const name = tokens && tokens.cookieName;
  if (typeof name !== "string" || !/^[A-Za-z0-9_.-]+$/.test(name))
    throw new Error("token file: no valid cookieName");
  return `${name}=${value}`;
}
