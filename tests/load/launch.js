// Launch-tier load test (P2-16 step I, AC4; ARCHITECTURE §12.1, TESTING §5). Run: `pnpm test:load:launch`
// (scripts/load-launch.ts: k6 + tests/load/sse-hold.ts + the queue-lag sampler together). Step N runs it against
// staging inside a freeze, after `load-seed seed` and `load-seed sessions --customers 5000`.
//
// Two constant-arrival scenarios (requests start on schedule whatever the latency, so a slow server shows up as
// latency and dropped iterations, never as a quietly lower rate):
//   mix    RATE req/s (30) for DURATION (15m): 70% browse (landing, shop landing, offers, wallet, shop page),
//          20% customer actions (Request points, Send privately, and one in ten a claim: "My offers", then one of the
//          offers `load-seed offers` sent the scan shop's members; without them claim is named on the
//          `k6-flows-skipped:` line), 10% staff (requests list, dashboard, a request approved from the scan shop).
//   scans  SCAN_RATE scans/s (10) on the scan shop from SCAN_START (5m) for SCAN_DURATION (5m): each scan reads the
//          member's QR token from the customer's own endpoint (refreshed before expiry, never the signing key),
//          then "verify" and "award" as the scanner page does. The scan limits (per team member, per shop; fail
//          closed) are never exempted: their refusals are counted and reported by code.
// A refusal (a limit, the one-open-request rule) is a business answer, counted, never a failed request; a session,
// input or server error is a failure.
//
// P5-11 (docs/plans/p5-11.md; `scripts/load-profile.ts` runs it): with PROFILE set, the scenarios come from
// tests/load/lib/profiles.js (RATE, SCAN_RATE and DURATION still override), the targets are recorded and never fail
// the run, and every failed request is sorted into an error of ours or overload (`k6-failure` / `k6-failures:` lines).
//
// Env (names only on any command line; values never printed): BASE_URL, RATE, DURATION, SCAN_RATE, SCAN_START,
// SCAN_DURATION, PROBES (40 scan-shop customers kept for sse-hold's probes; same value there), STAGING_BASIC_AUTH_USER/
// _PASSWORD, LOAD_TOKENS_FILE (as tests/load/smoke.js), SUMMARY_FILE (where the JSON summary is written).
import http from "k6/http";
import { check } from "k6";
import encoding from "k6/encoding";
import exec from "k6/execution";
import { randomBytes } from "k6/crypto";
import { Counter, Trend } from "k6/metrics";
import {
  DEFAULT_PROBES,
  SCAN_SHOP_INDEX,
  cookieHeader,
  customerShop,
  scanShopRoles,
  shopIsActive,
} from "./lib/load-map.js";
import { FAIL_LINES_PER_VU, sourceIpProblem } from "./lib/load-report.js";
import {
  CLAIM_REFUSAL_CODES,
  actionIdIn,
  actionOutcome,
  chunkPaths,
  flightString,
  flightStrings,
} from "./lib/next-actions.js";
import {
  FAILURE_CLASSES,
  RECORDING_THRESHOLDS,
  classLine,
  failureClass,
  failureLine,
  profileFor,
  profileScenarios,
  showsLoadShop,
  targetLines,
} from "./lib/profiles.js";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const TOKENS = __ENV.LOAD_TOKENS_FILE ? JSON.parse(open(__ENV.LOAD_TOKENS_FILE)) : null;
// The token file holds `cookieName` once and each session's value (step H); requests send `<name>=<value>`.
const STAFF = ((TOKENS && TOKENS.staff) || []).map((s) => ({
  shopId: s.shopId,
  role: s.role,
  cookie: cookieHeader(TOKENS, s.cookie),
}));
const PROBES = Number(__ENV.PROBES || DEFAULT_PROBES);

// Customers with their shop (load customers only).
const ALL = ((TOKENS && TOKENS.customers) || [])
  .map((c) => {
    const shop = customerShop(c.userId);
    return shop ? { userId: c.userId, cookie: cookieHeader(TOKENS, c.cookie), ...shop } : null;
  })
  .filter((c) => c !== null);
const ROLES = scanShopRoles(
  ALL.map((c) => c.userId),
  PROBES,
);
const byUser = new Map(ALL.map((c) => [c.userId, c]));
const SCAN_TARGETS = ROLES.scan.map((u) => byUser.get(u));
const CLAIM_CUSTOMERS = ROLES.claim.map((u) => byUser.get(u));
const APPROVE_CUSTOMERS = ROLES.request.map((u) => byUser.get(u));
// Signed-in browsing and customer actions: active shops outside the scan shop (a paused or closed shop answers its
// members' requests with FORBIDDEN, which is right, but would read as a failure here).
const ACTIVE = ALL.filter((c) => c.index !== SCAN_SHOP_INDEX && shopIsActive(c.index));

const BASIC =
  __ENV.STAGING_BASIC_AUTH_USER && __ENV.STAGING_BASIC_AUTH_PASSWORD
    ? `Basic ${encoding.b64encode(`${__ENV.STAGING_BASIC_AUTH_USER}:${__ENV.STAGING_BASIC_AUTH_PASSWORD}`)}`
    : "";

const FLOWS = [
  "landing",
  "shop-landing",
  "offers",
  "wallet",
  "customer-shop-page",
  "request",
  "feedback",
  "my-offers",
  "claim",
  "dashboard-home",
  "dashboard-requests",
  "approve-request",
  "approve",
  "member-qr",
  "scan-verify",
  "scan-award",
];
/** k6 metric names allow letters, digits and `_` only. */
const metric = (prefix, flow) => `${prefix}_${flow.replace(/-/g, "_")}`;
const trend = {};
const outcomes = { ok: {}, refused: {}, failed: {} };
for (const f of FLOWS) {
  trend[f] = new Trend(metric("t", f), true);
  for (const k of Object.keys(outcomes)) outcomes[k][f] = new Counter(metric(k, f));
}
const REFUSAL_COUNTERS = {};
for (const code of ["CONFLICT", "LIMIT_REACHED", "PLAN_RESTRICTED", "RATE_LIMITED", "NOT_FOUND"])
  REFUSAL_COUNTERS[code] = new Counter(`refused_code_${code}`);

/** P5-11: failed requests by class (tests/load/lib/profiles.js `failureClass`). */
const classes = {};
for (const c of FAILURE_CLASSES) classes[c] = new Counter(`class_${c.replace(/-/g, "_")}`);

const PROFILE = __ENV.PROFILE ? profileFor(__ENV.PROFILE, __ENV) : null;
const RATE = Number(__ENV.RATE || 30);
const SCAN_RATE = Number(__ENV.SCAN_RATE || 10);

export const options = {
  dns: { policy: "onlyIPv4" },
  maxRedirects: 0,
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max", "count"],
  scenarios: PROFILE
    ? profileScenarios(PROFILE)
    : {
        mix: {
          executor: "constant-arrival-rate",
          exec: "mix",
          rate: RATE,
          timeUnit: "1s",
          duration: __ENV.DURATION || "15m",
          preAllocatedVUs: Math.max(10, RATE * 2),
          maxVUs: Math.max(50, RATE * 10),
        },
        scans: {
          executor: "constant-arrival-rate",
          exec: "scan",
          rate: SCAN_RATE,
          timeUnit: "1s",
          startTime: __ENV.SCAN_START || "5m",
          duration: __ENV.SCAN_DURATION || "5m",
          preAllocatedVUs: Math.max(5, SCAN_RATE * 3),
          maxVUs: Math.max(20, SCAN_RATE * 10),
        },
      },
  // ARCHITECTURE §12.1 targets. A missed rate (dropped iterations) fails the run: launch tier wasn't reached.
  // A P5-11 profile only records them (human, 8 Dec: load targets are indicative).
  thresholds: PROFILE
    ? RECORDING_THRESHOLDS
    : {
        http_req_failed: ["rate<0.005"],
        "http_req_duration{kind:action}": ["p(95)<300", "p(99)<800"],
        "http_req_duration{kind:page}": ["p(95)<800"],
        checks: ["rate>0.995"],
        dropped_iterations: ["count==0"],
      },
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function headers(cookie, extra) {
  const h = Object.assign({}, extra || {});
  if (BASIC) h.Authorization = BASIC;
  if (cookie) h.Cookie = cookie;
  return h;
}

function uuid() {
  const b = new Uint8Array(randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** This VU's failure lines so far (each VU has its own copy of this module). */
let failureLines = 0;
/** Counts one failed request by class; in a P5-11 run also says when and which (the counters never cap). */
function recordFailure(f) {
  const kind = failureClass(f);
  classes[kind].add(1);
  if (!PROFILE || failureLines >= FAIL_LINES_PER_VU) return;
  failureLines += 1;
  console.log(
    failureLine({ class: kind, flow: f.flow, status: f.status, code: f.code, at: Date.now() }),
  );
}

/** `shopIndex`: the load shop the page must show by name (P5-11: an answer about another shop is wrong data). */
function page(path, cookie, name, shopIndex) {
  const res = http.get(`${BASE_URL}${path}`, {
    headers: headers(cookie),
    tags: { kind: "page", name },
  });
  trend[name].add(res.timings.duration);
  const answered = check(res, { [`${name} 200`]: (r) => r.status === 200 });
  const wrongData =
    PROFILE !== null &&
    answered &&
    shopIndex !== undefined &&
    !showsLoadShop(String(res.body || ""), shopIndex);
  const ok = answered && !wrongData;
  outcomes[ok ? "ok" : "failed"][name].add(1);
  if (!ok) recordFailure({ flow: name, status: res.status, wrongData });
  return res;
}

/** A server action called as the browser does; returns the flight body when the server answered (ok or refused). */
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
  trend[name].add(res.timings.duration);
  const body = String(res.body || "");
  const outcome =
    res.status === 200 ? actionOutcome(body, refusalCodes) : { kind: "failed", code: null };
  check(res, { [`${name} answered`]: () => outcome.kind !== "failed" });
  outcomes[outcome.kind][name].add(1);
  if (outcome.kind === "refused") REFUSAL_COUNTERS[outcome.code].add(1);
  if (outcome.kind === "failed")
    recordFailure({ flow: name, status: res.status, code: outcome.code });
  return outcome.kind === "failed" ? null : { body, outcome };
}

/**
 * The id of `exportName` from the chunks `path` loads, following chunk-to-chunk references one level down (the
 * scanner and the review sheet load lazily). Setup only; at most 150 chunk reads.
 */
function findAction(path, cookie, exportName) {
  const res = http.get(`${BASE_URL}${path}`, { headers: headers(cookie), tags: { kind: "setup" } });
  if (res.status !== 200) return null;
  const seen = new Set();
  let level = chunkPaths(res.body);
  for (let depth = 0; depth < 2 && level.length > 0; depth++) {
    const next = [];
    for (const chunk of level) {
      if (seen.has(chunk) || seen.size >= 150) continue;
      seen.add(chunk);
      const js = http.get(`${BASE_URL}${chunk}`, { headers: headers(""), tags: { kind: "setup" } });
      if (js.status !== 200) continue;
      const id = actionIdIn(js.body, exportName);
      if (id) return id;
      next.push(...chunkPaths(js.body));
    }
    level = next;
  }
  return null;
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
  const customer = ACTIVE[0];
  const staff = STAFF[0];
  const scanShopPage = APPROVE_CUSTOMERS[0] ? `/shops/${APPROVE_CUSTOMERS[0].shopId}` : null;
  const ids = {
    request: customer
      ? findAction(`/shops/${customer.shopId}`, customer.cookie, "requestPointsAction")
      : null,
    feedback: customer
      ? findAction(`/shops/${customer.shopId}`, customer.cookie, "sendFeedbackAction") ||
        findAction("/wallet", customer.cookie, "sendFeedbackAction")
      : null,
    approve: staff ? findAction("/dashboard/requests", staff.cookie, "approveRequestAction") : null,
    verify: staff ? findAction("/dashboard/scan", staff.cookie, "verifyMemberQrAction") : null,
    award: staff ? findAction("/dashboard/scan", staff.cookie, "scanAwardAction") : null,
  };
  if (!ids.request && scanShopPage && APPROVE_CUSTOMERS[0])
    ids.request = findAction(scanShopPage, APPROVE_CUSTOMERS[0].cookie, "requestPointsAction");

  // Offers there are only after `load-seed offers`: one member's "My offers" page says.
  const claimer = CLAIM_CUSTOMERS[0];
  if (claimer && offersOf(claimer, "setup").length > 0)
    ids.claim = findAction("/offers/saved", claimer.cookie, "claimOfferAction");

  const skipped = [];
  if (!ids.claim) skipped.push("claim");
  if (ACTIVE.length === 0) skipped.push("signed-in-browse", "customer-actions");
  if (!ids.request) skipped.push("request");
  if (!ids.feedback) skipped.push("feedback");
  if (STAFF.length === 0) skipped.push("staff");
  if (!ids.approve || APPROVE_CUSTOMERS.length === 0) skipped.push("approve");
  if (!ids.verify || !ids.award || SCAN_TARGETS.length === 0) skipped.push("scans");
  console.log(`k6-flows-skipped: ${skipped.length > 0 ? skipped.join(",") : "none"}`);
  console.log(
    `k6-launch-inputs: customers ${String(ALL.length)} active ${String(ACTIVE.length)} scan-targets ${String(
      SCAN_TARGETS.length,
    )} approve-customers ${String(APPROVE_CUSTOMERS.length)} staff ${String(STAFF.length)}`,
  );
  return ids;
}

function browse() {
  const customer = ACTIVE.length > 0 ? pick(ACTIVE) : null;
  const r = Math.random();
  if (!customer || r < 0.2) return page("/", "", "landing");
  if (r < 0.4)
    return page(`/s/${encodeURIComponent(customer.shopCode)}`, "", "shop-landing", customer.index);
  if (r < 0.6) return page("/offers", customer.cookie, "offers");
  if (r < 0.8) return page("/wallet", customer.cookie, "wallet", customer.index);
  return page(`/shops/${customer.shopId}`, customer.cookie, "customer-shop-page", customer.index);
}

/** The offers sent to `customer`, from their own "My offers" page. */
function offersOf(customer, kind) {
  const res =
    kind === "setup"
      ? http.get(`${BASE_URL}/offers/saved`, {
          headers: headers(customer.cookie),
          tags: { kind: "setup" },
        })
      : page("/offers/saved", customer.cookie, "my-offers");
  return res.status === 200 ? flightStrings(res.body, "offerId") : [];
}

/** One claim as a member makes it: open "My offers", claim one of them. The answer holds a live code: never printed. */
function claim(claimId) {
  const customer = pick(CLAIM_CUSTOMERS);
  const offers = offersOf(customer, "page");
  if (offers.length === 0) return null;
  return action(
    "/offers/saved",
    customer.cookie,
    claimId,
    { offerId: pick(offers) },
    "claim",
    CLAIM_REFUSAL_CODES,
  );
}

function customerAction(ids) {
  // Few: ~540 in 15 min at 30 req/s, for ~210 members with two load offers each (the rest are refused, counted).
  if (ids.claim && Math.random() < 0.1) return claim(ids.claim);
  const customer = ACTIVE.length > 0 ? pick(ACTIVE) : null;
  if (!customer) return browse();
  if (Math.random() < 0.5 && ids.request)
    return action(
      `/shops/${customer.shopId}`,
      customer.cookie,
      ids.request,
      { shopId: customer.shopId, idempotencyKey: uuid() },
      "request",
    );
  if (ids.feedback)
    return action(
      `/shops/${customer.shopId}`,
      customer.cookie,
      ids.feedback,
      {
        shopId: customer.shopId,
        stars: 1 + Math.floor(Math.random() * 5),
        chips: [],
        note: "",
        receiptId: null,
        aiUsed: false,
        idempotencyKey: uuid(),
      },
      "feedback",
    );
  return browse();
}

function staffAction(ids) {
  if (STAFF.length === 0) return browse();
  const staff = pick(STAFF);
  const r = Math.random();
  if (r < 0.3) return page("/dashboard", staff.cookie, "dashboard-home");
  if (r < 0.8 || !ids.request || !ids.approve || APPROVE_CUSTOMERS.length === 0)
    return page("/dashboard/requests", staff.cookie, "dashboard-requests");
  // A request from a scan-shop customer, approved by the team (under the staff per-award limit). 20% of staff
  // actions: ~540 in 15 min, about what ~105 members' 5 requests a day allow (the cap's refusals are counted).
  const customer = pick(APPROVE_CUSTOMERS);
  const sent = action(
    `/shops/${customer.shopId}`,
    customer.cookie,
    ids.request,
    { shopId: customer.shopId, idempotencyKey: uuid() },
    "approve-request",
  );
  const requestId = sent && flightString(sent.body, "requestId");
  if (!requestId || flightString(sent.body, "status") !== "pending") return sent;
  return action(
    "/dashboard/requests",
    staff.cookie,
    ids.approve,
    { shopId: customer.shopId, requestId, amountPence: 150 },
    "approve",
  );
}

export function mix(ids) {
  const r = Math.random();
  if (r < 0.7) browse();
  else if (r < 0.9) customerAction(ids);
  else staffAction(ids);
}

// Per VU: the scan target's current QR token (a VU scans one member and keeps its token until near expiry, as
// the customer's card does; ~15 reads an hour per VU, inside the per-member limit with ≤ 4 VUs per member).
let qr = null;

export function scan(ids) {
  if (!ids.verify || !ids.award || SCAN_TARGETS.length === 0 || STAFF.length === 0) return;
  const vu = exec.vu.idInTest;
  const target = SCAN_TARGETS[vu % SCAN_TARGETS.length];
  const staff = STAFF[vu % STAFF.length];
  if (!qr || qr.expiresAt - Date.now() < 60_000) {
    const res = http.get(`${BASE_URL}/api/me/member-qr`, {
      headers: headers(target.cookie),
      tags: { kind: "action", name: "member-qr" },
    });
    trend["member-qr"].add(res.timings.duration);
    let body = null;
    try {
      body = res.status === 200 ? res.json() : null;
    } catch {
      body = null;
    }
    const ok = check(res, {
      "member-qr 200": () => body !== null && typeof body.token === "string",
    });
    outcomes[ok ? "ok" : "failed"]["member-qr"].add(1);
    if (!ok) {
      recordFailure({ flow: "member-qr", status: res.status });
      return;
    }
    qr = { token: body.token, expiresAt: Number(body.expiresAt) };
  }
  const verified = action(
    "/dashboard/scan",
    staff.cookie,
    ids.verify,
    { shopId: target.shopId, token: qr.token },
    "scan-verify",
  );
  if (!verified || verified.outcome.kind !== "ok") return;
  action(
    "/dashboard/scan",
    staff.cookie,
    ids.award,
    {
      shopId: target.shopId,
      member: { token: qr.token },
      idempotencyKey: uuid(),
      amountPence: 150,
    },
    "scan-award",
  );
}

/** Compact lines (counts and timings only) on stdout, the full numbers as JSON to SUMMARY_FILE. */
export function handleSummary(data) {
  const m = data.metrics;
  const v = (name, stat) =>
    m[name] && m[name].values[stat] !== undefined ? m[name].values[stat] : null;
  const ms = (x) => (x === null ? "-" : `${Math.round(x)}ms`);
  const lines = [];
  for (const f of FLOWS) {
    const n = v(metric("t", f), "count");
    if (!n) continue;
    lines.push(
      `k6-flow: ${f} n ${String(n)} ok ${String(v(metric("ok", f), "count") || 0)} refused ${String(
        v(metric("refused", f), "count") || 0,
      )} failed ${String(v(metric("failed", f), "count") || 0)} p95 ${ms(v(metric("t", f), "p(95)"))} p99 ${ms(
        v(metric("t", f), "p(99)"),
      )}`,
    );
  }
  const codes = Object.keys(REFUSAL_COUNTERS)
    .map((c) => `${c} ${String(v(`refused_code_${c}`, "count") || 0)}`)
    .join(" ");
  lines.push(`k6-refusals: ${codes}`);
  lines.push(
    `k6-totals: requests ${String(v("http_reqs", "count") || 0)} rate ${(
      v("http_reqs", "rate") || 0
    ).toFixed(
      1,
    )}/s failed ${((v("http_req_failed", "rate") || 0) * 100).toFixed(2)}% dropped ${String(
      v("dropped_iterations", "count") || 0,
    )} max-vus ${String(v("vus_max", "max") || 0)}`,
  );
  if (PROFILE) {
    const counts = {};
    for (const c of FAILURE_CLASSES) counts[c] = v(`class_${c.replace(/-/g, "_")}`, "count") || 0;
    lines.push(classLine(counts), ...targetLines(m));
  }
  const failedThresholds = Object.keys(m).filter(
    (k) => m[k].thresholds && Object.values(m[k].thresholds).some((t) => !t.ok),
  );
  lines.push(
    `k6-thresholds: ${failedThresholds.length === 0 ? "all passed" : `failed ${failedThresholds.join(", ")}`}`,
  );
  const out = { stdout: `${lines.join("\n")}\n` };
  if (__ENV.SUMMARY_FILE) out[__ENV.SUMMARY_FILE] = JSON.stringify({ metrics: m }, null, 1);
  return out;
}
