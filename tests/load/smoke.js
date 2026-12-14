// k6 smoke load test (TESTING §5; P2-16 step G). Run: `pnpm test:load:smoke` (scripts/load-smoke.ts).
// Gate: `pnpm gate:phase --part staging` runs it at VUS=200 DURATION=5m against staging inside a freeze and samples
// the queue lag over SSH beside it (lag < 60 s); this file holds the HTTP thresholds.
//
// Flows (P1 + P2): landing `/`, shop landing `/s/<code>`; signed in: wallet, the customer shop page, "Request points"
// (server action), the staff dashboard home and requests page, "Approve" (server action); admin: `/admin/shops`.
// P3 (P3-14 step K, criterion 3): the offers feed `/offers`, the member's "My offers" `/offers/saved`, and "Claim"
// (server action) on one of the private offers `load-seed offers` sent the scan shop's members (staging has no
// storage for banners, KI-235). A claim's business answers (already claimed, open-code cap, daily limit) are counted
// as refusals; any other answer, NOT_FOUND included, is a failure. The end-of-run lines (`k6-claims: ok …`) let the
// gate tell a proven claim flow from one that met only refusals (NOT VERIFIED).
// P4 (P4-10 step F, criterion 3): the Market home `/market`, a listing's detail `/market/<id>` and "Show number"
// (`POST /api/market/reveal`) on the load seed's live listings (their fixed ids, read from the signed-in Market page);
// each customer reveals at most 5 listings a day (the 6th would need a security check), so the buyer, connection and
// burst limits answer as refusals (`RATE_LIMITED`; `CONFLICT` for an ended or hidden listing), `INTERNAL` or any other
// answer as a failure. Stack the Gold: a practice game started (`startGameAction`), played from the session's own seed
// with the engine's pure functions (lib/game-play.js, scored like a person's game), and submitted
// (`submitGameScoreAction`) once the session is as old as the game took; anything but `scored` is a failure (an
// `unverified` play writes a fraud flag). `k6-reveals:` / `k6-games:` lines as for claims.
// Server actions are called the way the browser calls them: their ids are read once in setup() from the page's own
// JS chunks (`createServerReference("<id>", …, "<exportName>")`), so no build-specific id is hard-coded here.
//
// Env (names only on any command line; values never printed):
//   BASE_URL                      target (default http://localhost:3000)
//   VUS, DURATION                 load shape (default 5 VUs, 20 s)
//   RATE                          requests/s the VUs offer together (default 30, the launch peak, ARCHITECTURE §12.1):
//                                 each VU pauses ~VUS/RATE s after every request (P2-16 step K, DECISIONS "P2-16 K")
//   STAGING_BASIC_AUTH_USER/_PASSWORD  staging's basic-auth login, sent only to BASE_URL's host
//   SHOP_CODE                     a joinable shop code for `/s/<code>` (else the token file's first customer shop)
//   LOAD_TOKENS_FILE              JSON from `load-seed sessions` (step H), read with open() from a read-only mount:
//                                   { "cookieName": "<name>", "customers": [{ "userId": "<uuid>", "cookie": "<value>" }],
//                                     "staff": [{ "shopId": "<uuid>", "role": "owner|staff", "cookie": "<value>" }] }
//                                 A customer's shop comes from the seed's fixed id pattern (lib/load-map.js).
//   ADMIN_COOKIE_FILE             one line `<name>=<value>`: a signed-in staging admin session (operator-made; the
//                                 load seed makes no admin accounts, F1). Used by VUs 1–2 only.
// Every failed check prints one `k6-fail flow=… status=…[ code=…][ to=…]` line (lib/load-report.js: never a cookie,
// body or header; ≤ FAIL_LINES_PER_VU per VU), which the gate tallies.
// A flow without its inputs is skipped and named on the `k6-flows-skipped:` line, which the gate reports as
// NOT VERIFIED (never a silent pass).
import http from "k6/http";
import { check, sleep } from "k6";
import encoding from "k6/encoding";
import exec from "k6/execution";
import { randomBytes } from "k6/crypto";
import { Counter } from "k6/metrics";
import { cookieHeader, customerShop } from "./lib/load-map.js";
import {
  FAIL_LINES_PER_VU,
  failLine,
  meanPauseSec,
  redirectPath,
  smokeSummaryLines,
  sourceIpProblem,
} from "./lib/load-report.js";
import { loadPlay } from "./lib/game-play.js";
import {
  CLAIM_REFUSAL_CODES,
  GAME_REFUSAL_CODES,
  REVEAL_REFUSAL_CODES,
  actionIdIn,
  actionOutcome,
  chunkPaths,
  flightInt,
  flightString,
  flightStrings,
  loadListingIds,
  routeOutcome,
} from "./lib/next-actions.js";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const TOKENS = __ENV.LOAD_TOKENS_FILE ? JSON.parse(open(__ENV.LOAD_TOKENS_FILE)) : null;
const ADMIN_COOKIE = __ENV.ADMIN_COOKIE_FILE ? open(__ENV.ADMIN_COOKIE_FILE).trim() : "";
// Each customer with its shop (customers that aren't load customers are dropped: no guessed shop).
const CUSTOMERS = ((TOKENS && TOKENS.customers) || [])
  .map((c) => {
    const shop = customerShop(c.userId);
    return shop
      ? { cookie: cookieHeader(TOKENS, c.cookie), shopId: shop.shopId, shopCode: shop.shopCode }
      : null;
  })
  .filter((c) => c !== null);
const STAFF = ((TOKENS && TOKENS.staff) || []).map((s) => ({
  shopId: s.shopId,
  cookie: cookieHeader(TOKENS, s.cookie),
}));
const SHOP_CODE = __ENV.SHOP_CODE || (CUSTOMERS[0] && CUSTOMERS[0].shopCode) || "";

const BASIC =
  __ENV.STAGING_BASIC_AUTH_USER && __ENV.STAGING_BASIC_AUTH_PASSWORD
    ? `Basic ${encoding.b64encode(`${__ENV.STAGING_BASIC_AUTH_USER}:${__ENV.STAGING_BASIC_AUTH_PASSWORD}`)}`
    : "";

const VUS = Number(__ENV.VUS || 5);
const RATE = Number(__ENV.RATE || 30);
/** Mean pause after each request, so the VUs together offer about RATE requests a second (not "as fast as answered"). */
const PAUSE_S = meanPauseSec(VUS, RATE);

/** A pause of 0.5–1.5 × PAUSE_S (think time between a user's requests; k6 VU pacing, not a test wait). */
function think() {
  if (PAUSE_S > 0) sleep(PAUSE_S * (0.5 + Math.random()));
}

/** This VU's failure lines so far (each VU has its own copy of this module). */
let failLines = 0;
function reportFailure(res, flow, code) {
  if (failLines > FAIL_LINES_PER_VU) return;
  failLines += 1;
  if (failLines > FAIL_LINES_PER_VU) {
    console.log(`k6-fail-capped vu=${String(exec.vu.idInTest)}`);
    return;
  }
  const f = { flow, status: res.status };
  if (code !== undefined) f.code = code;
  if (res.status >= 300 && res.status < 400) f.to = redirectPath(res.headers.Location, BASE_URL);
  if (res.status === 0) f.error = res.error_code;
  console.log(failLine(f));
}

/** Action results that are a business answer (cap, one open request, limit), not a server failure. */
const refusals = new Counter("action_refusals");
/** Claims by outcome (P3-14 step K): `claims_ok` 0 at the end means the claim flow proved nothing. */
const claimsOk = new Counter("claims_ok");
const claimsRefused = new Counter("claims_refused");
const claimsFailed = new Counter("claims_failed");
/** Reveals and scored games by outcome (P4-10 step F): `*_ok` 0 at the end means that flow proved nothing. */
const revealsOk = new Counter("reveals_ok");
const revealsRefused = new Counter("reveals_refused");
const revealsFailed = new Counter("reveals_failed");
const gamesOk = new Counter("games_ok");
const gamesRefused = new Counter("games_refused");
const gamesFailed = new Counter("games_failed");
/** Distinct listings one customer reveals a day: the 6th would need a Turnstile token (REVEAL_LIMITS.turnstileAfter). */
const REVEALS_PER_CUSTOMER = 5;
/** This VU's member's private offers, read once from its "My offers" page (each VU has its own copy). */
let myOffers = null;

export const options = {
  vus: VUS,
  duration: __ENV.DURATION || "20s",
  dns: { policy: "onlyIPv4" },
  // Never follow a redirect silently: a signed-in page that bounces to sign-in must fail, not pass as a 200.
  maxRedirects: 0,
  thresholds: {
    http_req_failed: ["rate<0.005"],
    "http_req_duration{kind:action}": ["p(95)<300", "p(99)<800"],
    "http_req_duration{kind:page}": ["p(95)<800"],
    checks: ["rate>0.995"],
  },
};

function headers(cookie, extra) {
  const h = Object.assign({}, extra || {});
  if (BASIC) h.Authorization = BASIC;
  if (cookie) h.Cookie = cookie;
  return h;
}

function page(path, cookie, name) {
  const res = http.get(`${BASE_URL}${path}`, {
    headers: headers(cookie),
    tags: { kind: "page", name },
  });
  if (!check(res, { [`${name} 200`]: (r) => r.status === 200 })) reportFailure(res, name);
  think();
  return res;
}

function uuid() {
  const b = new Uint8Array(randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The server action ids for `exportNames`, from the JS chunks `path` loads (setup only); a missing one is null. */
function findActions(path, cookie, exportNames) {
  const found = Object.fromEntries(exportNames.map((n) => [n, null]));
  const res = http.get(`${BASE_URL}${path}`, { headers: headers(cookie), tags: { kind: "setup" } });
  if (res.status !== 200) return found;
  for (const chunk of chunkPaths(res.body)) {
    if (exportNames.every((n) => found[n])) break;
    const js = http.get(`${BASE_URL}${chunk}`, { headers: headers(""), tags: { kind: "setup" } });
    if (js.status !== 200) continue;
    for (const n of exportNames) if (!found[n]) found[n] = actionIdIn(js.body, n);
  }
  return found;
}

/** The server action id for `exportName`, from the JS chunks `path` loads (setup only). */
function findAction(path, cookie, exportName) {
  return findActions(path, cookie, [exportName])[exportName];
}

/** The load seed's listings the signed-in Market home shows (setup only). */
function findListings(cookie) {
  const res = http.get(`${BASE_URL}/market`, { headers: headers(cookie), tags: { kind: "setup" } });
  return res.status === 200 ? loadListingIds(res.body) : [];
}

/**
 * Calls a server action as the browser does; returns the flight body (text) or null on an HTTP failure.
 * `refusalCodes`: the flow's business answers (default: the shared list).
 */
function action(path, cookie, id, input, name, refusalCodes) {
  const res = http.post(`${BASE_URL}${path}`, JSON.stringify([input]), {
    headers: headers(cookie, {
      Accept: "text/x-component",
      "Content-Type": "text/plain;charset=UTF-8",
      "Next-Action": id,
      Origin: BASE_URL,
    }),
    tags: { kind: "action", name },
  });
  const body = String(res.body || "");
  const outcome = actionOutcome(body, refusalCodes);
  const ok = check(res, {
    [`${name} 200`]: (r) => r.status === 200,
    [`${name} answered`]: () => outcome.kind !== "failed",
  });
  if (res.status !== 200) reportFailure(res, name);
  else if (outcome.kind === "failed") reportFailure(res, name, outcome.code);
  think();
  if (outcome.kind === "refused") refusals.add(1, { name, code: outcome.code });
  return ok ? body : null;
}

/** P2-16 step N: with LOAD_TEST_IP set, abort unless this run reaches Cloudflare from exactly that IPv4. */
function checkSourceIp() {
  if (!__ENV.LOAD_TEST_IP) return;
  const res = http.get(`${BASE_URL}/cdn-cgi/trace`, { tags: { kind: "setup" } });
  const problem = sourceIpProblem(__ENV.LOAD_TEST_IP, res.status === 200 ? String(res.body) : "");
  if (problem) exec.test.abort(problem);
  console.log("k6-source-ip: matches LOAD_TEST_IP");
}

export function setup() {
  checkSourceIp();
  const customer = CUSTOMERS[0];
  const staff = customer && STAFF.find((s) => s.shopId === customer.shopId);
  const ids = {
    request: customer
      ? findAction(`/shops/${customer.shopId}`, customer.cookie, "requestPointsAction")
      : null,
    approve: staff ? findAction("/dashboard/requests", staff.cookie, "approveRequestAction") : null,
    claim: customer ? findAction("/offers/saved", customer.cookie, "claimOfferAction") : null,
    listings: customer ? findListings(customer.cookie) : [],
    game: customer
      ? findActions("/game", customer.cookie, ["startGameAction", "submitGameScoreAction"])
      : {},
  };
  const skipped = [];
  if (!SHOP_CODE) skipped.push("shop-landing");
  if (CUSTOMERS.length === 0)
    skipped.push("wallet", "customer-shop-page", "offers", "my-offers", "market-home");
  if (!ids.request) skipped.push("request");
  if (STAFF.length === 0) skipped.push("dashboard-home", "dashboard-requests");
  if (!ids.approve) skipped.push("approve");
  if (!ids.claim) skipped.push("claim");
  if (ids.listings.length === 0) skipped.push("listing-detail", "reveal");
  if (!ids.game.startGameAction || !ids.game.submitGameScoreAction) skipped.push("game");
  if (!ADMIN_COOKIE) skipped.push("admin-shops");
  // The gate reads these lines (flow names and the load shape only).
  console.log(`k6-flows-skipped: ${skipped.length > 0 ? skipped.join(",") : "none"}`);
  console.log(
    `k6-offered: about ${String(RATE)} req/s (${String(VUS)} VUs, mean pause ${PAUSE_S.toFixed(1)} s per request)`,
  );
  return ids;
}

export default function smoke(ids) {
  const vu = exec.vu.idInTest;
  // Spread the VUs' first requests over one pause, so the run doesn't open with VUS requests at once.
  if (exec.vu.iterationInScenario === 0 && PAUSE_S > 0) sleep(Math.random() * PAUSE_S);
  page("/", "", "landing");
  if (SHOP_CODE) page(`/s/${encodeURIComponent(SHOP_CODE)}`, "", "shop-landing");

  const customer = CUSTOMERS.length > 0 ? CUSTOMERS[(vu - 1) % CUSTOMERS.length] : null;
  if (customer) {
    page("/wallet", customer.cookie, "wallet");
    page(`/shops/${customer.shopId}`, customer.cookie, "customer-shop-page");
  }
  const staff = customer ? STAFF.find((s) => s.shopId === customer.shopId) : null;
  if (staff) {
    page("/dashboard", staff.cookie, "dashboard-home");
    page("/dashboard/requests", staff.cookie, "dashboard-requests");
  }
  if (customer && ids.request) {
    const body = action(
      `/shops/${customer.shopId}`,
      customer.cookie,
      ids.request,
      { shopId: customer.shopId, idempotencyKey: uuid() },
      "request",
    );
    const requestId = body && flightString(body, "requestId");
    if (staff && ids.approve && requestId && flightString(body, "status") === "pending") {
      action(
        "/dashboard/requests",
        staff.cookie,
        ids.approve,
        { shopId: customer.shopId, requestId, amountPence: 500 },
        "approve",
      );
    }
  }
  if (customer) claimFlow(customer, ids.claim);
  if (customer) marketFlow(customer, (vu - 1) % CUSTOMERS.length, ids.listings);
  if (customer && ids.game.startGameAction && ids.game.submitGameScoreAction)
    gameFlow(customer, ids.game.startGameAction, ids.game.submitGameScoreAction);
  if (ADMIN_COOKIE && vu <= 2) page("/admin/shops", ADMIN_COOKIE, "admin-shops");
}

/** The offers feed, the member's "My offers", and one claim of an offer it was sent (a different one each time). */
function claimFlow(customer, claimId) {
  page("/offers", customer.cookie, "offers");
  const saved = page("/offers/saved", customer.cookie, "my-offers");
  if (myOffers === null || myOffers.length === 0)
    myOffers = saved.status === 200 ? flightStrings(saved.body, "offerId") : [];
  if (!claimId || myOffers.length === 0) return;
  const offerId = myOffers[exec.vu.iterationInScenario % myOffers.length];
  const body = action(
    "/offers/saved",
    customer.cookie,
    claimId,
    { offerId },
    "claim",
    CLAIM_REFUSAL_CODES,
  );
  // Counted from the outcome only: a claim's answer holds a live redemption code, never printed (finding 7).
  const kind = body === null ? "failed" : actionOutcome(body, CLAIM_REFUSAL_CODES).kind;
  if (kind === "ok") claimsOk.add(1);
  else if (kind === "refused") claimsRefused.add(1);
  else claimsFailed.add(1);
}

/**
 * The Market home, one listing's detail and "Show number" on it. Customer `index` keeps to its own
 * REVEALS_PER_CUSTOMER listings (a repeat reveal is free and never needs a security check).
 */
function marketFlow(customer, index, listings) {
  page("/market", customer.cookie, "market-home");
  if (listings.length === 0) return;
  const pick =
    (index * REVEALS_PER_CUSTOMER + (exec.vu.iterationInScenario % REVEALS_PER_CUSTOMER)) %
    listings.length;
  const listingId = listings[pick];
  page(`/market/${listingId}`, customer.cookie, "listing-detail");
  const res = http.post(`${BASE_URL}/api/market/reveal`, JSON.stringify({ listingId }), {
    headers: headers(customer.cookie, { "Content-Type": "application/json", Origin: BASE_URL }),
    tags: { kind: "action", name: "reveal" },
    // A limit (429) or a listing's state (409) is a business answer, not a failed request.
    responseCallback: http.expectedStatuses(200, 409, 429),
  });
  // Counted from the status and code only: the answer holds a seller's number, never printed.
  const outcome = routeOutcome(res.status, String(res.body || ""), REVEAL_REFUSAL_CODES);
  if (!check(res, { "reveal answered": () => outcome.kind !== "failed" }))
    reportFailure(res, "reveal", outcome.code);
  think();
  if (outcome.kind === "ok") revealsOk.add(1);
  else if (outcome.kind === "refused") {
    revealsRefused.add(1);
    refusals.add(1, { name: "reveal", code: outcome.code });
  } else revealsFailed.add(1);
}

/**
 * A practice game of Stack the Gold: start, play from the session's seed, wait until the session is as old as the
 * game (the server's clock bound), submit. Anything but `scored` fails: an `unverified` play is a fraud flag.
 */
function gameFlow(customer, startId, submitId) {
  const startedAt = Date.now();
  const started = action(
    "/game",
    customer.cookie,
    startId,
    { shopId: null },
    "game-start",
    GAME_REFUSAL_CODES,
  );
  const sessionId = started && flightString(started, "sessionId");
  const seed = started && flightInt(started, "seed");
  if (!sessionId || seed === null) {
    if (started && actionOutcome(started, GAME_REFUSAL_CODES).kind === "refused")
      gamesRefused.add(1);
    else gamesFailed.add(1);
    return;
  }
  const play = loadPlay(seed, 1 + (exec.vu.iterationInScenario % 5));
  const wait = play.gameMs + 250 - (Date.now() - startedAt);
  if (wait > 0) sleep(wait / 1000);
  const body = action(
    "/game",
    customer.cookie,
    submitId,
    { sessionId, seed, score: play.score, drops: play.drops },
    "game-submit",
    GAME_REFUSAL_CODES,
  );
  const kind = body === null ? "failed" : actionOutcome(body, GAME_REFUSAL_CODES).kind;
  if (kind === "refused") gamesRefused.add(1);
  else if (kind === "ok" && flightString(body, "status") === "scored") gamesOk.add(1);
  else {
    gamesFailed.add(1);
    // Answered, but not scored (`unverified` or `superseded`): one capped failure line, no body.
    if (kind === "ok") reportFailure({ status: 200, headers: {} }, "game-submit", "NOT_SCORED");
  }
}

/** Compact end-of-run lines (counts only; tests/load/lib/load-report.js `smokeSummaryLines`), read by the gate. */
export function handleSummary(data) {
  return { stdout: `${smokeSummaryLines(data.metrics).join("\n")}\n` };
}
