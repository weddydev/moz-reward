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

const CHUNK_RE = /(?:\/_next\/)?static\/chunks\/[A-Za-z0-9_.~-]+\.js/g;
// A literal pattern (no regex built from a variable); the export name is compared after the match.
const REFERENCE_RE = /createServerReference\)\("([0-9a-f]{40,})",[^)]*?"([A-Za-z0-9_$]+)"\)/g;
const OUTCOME_RE = /"ok":(true|false)(?:,"error":\{"code":"([A-Z_]+)")?/;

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
 * An action's answer: `ok`, `refused` (a REFUSAL_CODES code) or `failed` (any other code, or no `{ ok }` at all,
 * e.g. a proxy error page).
 * @param {string} body
 * @returns {{ kind: "ok" | "refused" | "failed", code: string | null }}
 */
export function actionOutcome(body) {
  const m = OUTCOME_RE.exec(String(body || ""));
  if (!m) return { kind: "failed", code: null };
  if (m[1] === "true") return { kind: "ok", code: null };
  const code = m[2] || null;
  return { kind: code !== null && REFUSAL_CODES.includes(code) ? "refused" : "failed", code };
}

/**
 * A plain string field (ids, enums: `[A-Za-z0-9_.:-]`) from a flight body, or null.
 * @param {string} body @param {string} field
 * @returns {string | null}
 */
export function flightString(body, field) {
  const re = /"([A-Za-z]+)":"([A-Za-z0-9_.:-]{1,64})"/g;
  for (const m of String(body).matchAll(re)) if (m[1] === field) return m[2];
  return null;
}
