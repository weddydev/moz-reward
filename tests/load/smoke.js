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
import {
  CLAIM_REFUSAL_CODES,
  actionIdIn,
  actionOutcome,
  chunkPaths,
  flightString,
  flightStrings,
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

/** The server action id for `exportName`, from the JS chunks `path` loads (setup only). */
function findAction(path, cookie, exportName) {
  const res = http.get(`${BASE_URL}${path}`, { headers: headers(cookie), tags: { kind: "setup" } });
  if (res.status !== 200) return null;
  for (const chunk of chunkPaths(res.body)) {
    const js = http.get(`${BASE_URL}${chunk}`, { headers: headers(""), tags: { kind: "setup" } });
    if (js.status !== 200) continue;
    const id = actionIdIn(js.body, exportName);
    if (id) return id;
  }
  return null;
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
  };
  const skipped = [];
  if (!SHOP_CODE) skipped.push("shop-landing");
  if (CUSTOMERS.length === 0) skipped.push("wallet", "customer-shop-page", "offers", "my-offers");
  if (!ids.request) skipped.push("request");
  if (STAFF.length === 0) skipped.push("dashboard-home", "dashboard-requests");
  if (!ids.approve) skipped.push("approve");
  if (!ids.claim) skipped.push("claim");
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

/** Compact end-of-run lines (counts only; tests/load/lib/load-report.js `smokeSummaryLines`), read by the gate. */
export function handleSummary(data) {
  return { stdout: `${smokeSummaryLines(data.metrics).join("\n")}\n` };
}
