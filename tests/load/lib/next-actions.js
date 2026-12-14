// Calling Next server actions from a load script the way the browser does (P2-16 step I): the action id is read
// from the page's own JS chunks (`createServerReference("<id>", …, "<exportName>")`), so no build-specific id is
// hard-coded, and the flight answer is read for `{ ok, error.code }`. Pure string functions: k6 (tests/load/*.js)
// and Node (tests/load/sse-hold.ts) both import this file; unit test scripts/lib/next-actions.test.ts.

/**
 * Codes that are a business answer under load (a limit, the one-open-request rule, a shop's plan state, a member
 * not found), not a server failure. Anything else (a session, input or server problem) counts as failed.
 */
export const REFUSAL_CODES = [
  "CONFLICT",
  "LIMIT_REACHED",
  "PLAN_RESTRICTED",
  "RATE_LIMITED",
  "NOT_FOUND",
];

/**
 * A claim's business answers (P3-14 step K): already claimed / all claimed, the open-code cap, the daily claim limit.
 * NOT_FOUND is not one: the smoke claims only offers the member's own "My offers" page lists, so "not found" there
 * is a real failure (security design check 9 Dec, finding 6).
 */
export const CLAIM_REFUSAL_CODES = ["CONFLICT", "LIMIT_REACHED", "RATE_LIMITED"];

/**
 * A reveal's business answers (P4-10 step F): the buyer's or the connection's limits (`RATE_LIMITED`: the per-minute
 * burst, the per-IP hour, the day sets) and the listing's state (`CONFLICT`: ended, hidden, own). A security check
 * asked for (`VALIDATION`, TURNSTILE_REQUIRED) is a failure: the smoke reveals at most 5 listings a buyer a day.
 */
export const REVEAL_REFUSAL_CODES = ["RATE_LIMITED", "CONFLICT", "LIMIT_REACHED"];

/** A game's start and submit refusals: their per-user limits (60 an hour each, fail closed). */
export const GAME_REFUSAL_CODES = ["RATE_LIMITED", "LIMIT_REACHED"];

const CHUNK_RE = /(?:\/_next\/)?static\/chunks\/[A-Za-z0-9_.~-]+\.js/g;
// A literal pattern (no regex built from a variable); the export name is compared after the match.
const REFERENCE_RE = /createServerReference\)\("([0-9a-f]{40,})",[^)]*?"([A-Za-z0-9_$]+)"\)/g;
const OUTCOME_RE = /"ok":(true|false)(?:,"error":\{"code":"([A-Z_]+)")?/;
// A page's HTML carries its flight as JSON string literals in `self.__next_f.push([1,"…"])` calls (quotes escaped).
const PUSH_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const FIELD_RE = /"([A-Za-z]+)":"([A-Za-z0-9_.:-]{1,64})"/g;
// A whole-number field: digits not followed by a fraction, exponent or more digits.
const INT_RE = /"([A-Za-z]+)":(-?\d{1,16})(?![\d.eE])/g;
// The load seed's listing ids (src/server/db/load-seed.ts `loadId("listing", i)`): nothing else has this shape.
const LOAD_LISTING_RE = /10ad5eed-0007-7000-8000-[0-9a-f]{12}/g;
const ROUTE_CODE_RE = /"error":\{"code":"([A-Z_]+)"/;

/**
 * The flight text in `body`: a page's HTML → its decoded `__next_f` push strings joined (a row may span two pushes;
 * nothing outside them is read); anything else (an action's raw flight answer) as it is.
 * @param {string} body
 * @returns {string}
 */
function flightText(body) {
  const text = String(body);
  const chunks = [];
  for (const m of text.matchAll(PUSH_RE)) chunks.push(JSON.parse(m[1]));
  return chunks.length > 0 ? chunks.join("") : text;
}

/**
 * Every JS chunk `html` loads, once each, as `/_next/static/chunks/<file>.js`.
 * @param {string} html
 * @returns {string[]}
 */
export function chunkPaths(html) {
  const out = new Set();
  for (const m of String(html).matchAll(CHUNK_RE))
    out.add(`/_next/${m[0].replace(/^\/_next\//, "")}`);
  return [...out];
}

/**
 * The server action id exported as `exportName` in chunk `js`, or null.
 * @param {string} js @param {string} exportName
 * @returns {string | null}
 */
export function actionIdIn(js, exportName) {
  for (const m of String(js).matchAll(REFERENCE_RE)) if (m[2] === exportName) return m[1];
  return null;
}

/**
 * An action's answer: `ok`, `refused` (one of `refusalCodes`, default REFUSAL_CODES) or `failed` (any other code, or
 * no `{ ok }` at all, e.g. a proxy error page).
 * @param {string} body @param {readonly string[]} [refusalCodes]
 * @returns {{ kind: "ok" | "refused" | "failed", code: string | null }}
 */
export function actionOutcome(body, refusalCodes = REFUSAL_CODES) {
  const m = OUTCOME_RE.exec(String(body || ""));
  if (!m) return { kind: "failed", code: null };
  if (m[1] === "true") return { kind: "ok", code: null };
  const code = m[2] || null;
  return { kind: code !== null && refusalCodes.includes(code) ? "refused" : "failed", code };
}

/**
 * A plain string field (ids, enums: `[A-Za-z0-9_.:-]`) from a flight body or a page's HTML, or null.
 * @param {string} body @param {string} field
 * @returns {string | null}
 */
export function flightString(body, field) {
  for (const m of flightText(body).matchAll(FIELD_RE)) if (m[1] === field) return m[2];
  return null;
}

/**
 * Every distinct value of a plain string field in a flight body or a page's HTML, in page order (e.g. each `offerId` on "My offers").
 * @param {string} body @param {string} field
 * @returns {string[]}
 */
export function flightStrings(body, field) {
  const out = new Set();
  for (const m of flightText(body).matchAll(FIELD_RE)) if (m[1] === field) out.add(m[2]);
  return [...out];
}

/**
 * A whole-number field (e.g. a game's `seed`) from a flight body or a page's HTML, or null.
 * @param {string} body @param {string} field
 * @returns {number | null}
 */
export function flightInt(body, field) {
  for (const m of flightText(body).matchAll(INT_RE)) if (m[1] === field) return Number(m[2]);
  return null;
}

/**
 * The load seed's listings a page shows (its links to `/market/<id>`), each once, in page order.
 * @param {string} html
 * @returns {string[]}
 */
export function loadListingIds(html) {
  return [...new Set(String(html).match(LOAD_LISTING_RE) || [])];
}

/**
 * A JSON route's answer (e.g. `POST /api/market/reveal`): 200 with `{ "data": … }` is `ok`; `{ ok: false, error: {
 * code } }` is `refused` when the code is one of `refusalCodes` (default REVEAL_REFUSAL_CODES), else `failed`; any
 * other body (a proxy page, nothing) is `failed`.
 * @param {number} status @param {string} body @param {readonly string[]} [refusalCodes]
 * @returns {{ kind: "ok" | "refused" | "failed", code: string | null }}
 */
export function routeOutcome(status, body, refusalCodes = REVEAL_REFUSAL_CODES) {
  const text = String(body || "");
  if (status === 200)
    return text.startsWith('{"data":')
      ? { kind: "ok", code: null }
      : { kind: "failed", code: null };
  const m = ROUTE_CODE_RE.exec(text);
  if (!m) return { kind: "failed", code: null };
  return { kind: refusalCodes.includes(m[1]) ? "refused" : "failed", code: m[1] };
}
