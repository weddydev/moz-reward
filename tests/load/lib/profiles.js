// The P5-11 load profiles (docs/plans/p5-11.md; phases/P5.md "P5-11"), in plain JS for k6 (tests/load/launch.js) and
// Node (scripts/load-profile.ts). Pure functions, no k6 or Node imports; unit test scripts/lib/profiles.test.ts.
//
// A profile's numbers are guides (human, 8 Dec 2026): `targetLines` records each measured value beside its target
// and nothing fails on one. What a run must find is errors in our own code: `failureClass` sorts every failed request
// into those (internal, wrong-data, broken-flow) and the rest (overload, limited).

/**
 * `mix` = requests a second of the 70/20/10 mix, `scan` = scans a second on the scan shop (0 = that scenario is off),
 * `sse` = streams held by tests/load/sse-hold.ts beside k6, `fanout` = members of the fan-out shop.
 */
export const PROFILES = {
  peak2x: { mix: 60, scan: 0, duration: "30m", sse: 0, fanout: 0, what: "2x launch peak" },
  soak: { mix: 30, scan: 0, duration: "1h", sse: 0, fanout: 0, what: "launch peak for an hour" },
  spike: { mix: 150, scan: 0, duration: "2m", sse: 0, fanout: 0, what: "5x launch peak, short" },
  sse: { mix: 5, scan: 0, duration: "10m", sse: 1000, fanout: 0, what: "1,000 live streams" },
  scans: { mix: 0, scan: 10, duration: "5m", sse: 0, fanout: 0, what: "10 scans/s on one shop" },
  fanout: {
    mix: 0,
    scan: 0,
    duration: "15m",
    sse: 0,
    fanout: 10000,
    what: "one announcement to 10,000 members",
  },
  "deploy-window": {
    mix: 5,
    scan: 0,
    duration: "30m",
    sse: 0,
    fanout: 0,
    what: "steady low rate across a deploy and a rollback (C-304)",
  },
};

const DURATION_RE = /^(\d{1,5})(s|m|h)$/;
const UNIT = { s: 1, m: 60, h: 3600 };
/** Nothing in P5-11 is longer than the hour's soak; a typo must not start an all-night run. */
const MAX_DURATION_SEC = 2 * 3600;

/** @param {string} text @returns {number} seconds */
export function durationSec(text) {
  const m = DURATION_RE.exec(String(text));
  const sec = m ? Number(m[1]) * UNIT[m[2]] : 0;
  if (sec < 1 || sec > MAX_DURATION_SEC)
    throw new Error("DURATION must be like 45s, 30m or 1h (at most 2h)");
  return sec;
}

const whole = (name, value, fallback, max) => {
  if (value === undefined || value === "") return fallback;
  if (!/^\d{1,6}$/.test(String(value)) || Number(value) > max)
    throw new Error(`${name} must be a whole number from 0 to ${String(max)}`);
  return Number(value);
};

/**
 * @typedef {{ name: string, mix: number, scan: number, sse: number, fanout: number, duration: string,
 *   durationSec: number, reduced: boolean }} LoadProfile
 */

/**
 * The profile `name` with this run's overrides (RATE, SCAN_RATE, DURATION, SSE_CONNECTIONS, FANOUT_MEMBERS). An
 * override only changes a part the profile has; `reduced` says the run is smaller than the brief's.
 * @param {string} name @param {Record<string, string | undefined>} env
 * @returns {LoadProfile}
 */
export function profileFor(name, env) {
  if (!Object.prototype.hasOwnProperty.call(PROFILES, name))
    throw new Error(`unknown profile (one of ${Object.keys(PROFILES).join(", ")})`);
  const p = PROFILES[name];
  const duration = env.DURATION || p.duration;
  const out = {
    name,
    mix: p.mix === 0 ? 0 : whole("RATE", env.RATE, p.mix, 200),
    scan: p.scan === 0 ? 0 : whole("SCAN_RATE", env.SCAN_RATE, p.scan, 50),
    sse: p.sse === 0 ? 0 : whole("SSE_CONNECTIONS", env.SSE_CONNECTIONS, p.sse, 2000),
    fanout: p.fanout === 0 ? 0 : whole("FANOUT_MEMBERS", env.FANOUT_MEMBERS, p.fanout, 10000),
    duration,
    durationSec: durationSec(duration),
  };
  return {
    ...out,
    reduced:
      out.mix < p.mix ||
      out.scan < p.scan ||
      out.sse < p.sse ||
      out.fanout < p.fanout ||
      out.durationSec < durationSec(p.duration),
  };
}

/**
 * k6 `scenarios` for a profile: constant arrival (requests start on schedule whatever the latency), a part with rate
 * 0 left out (k6 refuses a rate of 0).
 * @param {LoadProfile} p @returns {Record<string, Record<string, string | number>>}
 */
export function profileScenarios(p) {
  const arrival = (exec, rate, startVus, maxVus) => ({
    executor: "constant-arrival-rate",
    exec,
    rate,
    timeUnit: "1s",
    duration: p.duration,
    preAllocatedVUs: startVus,
    maxVUs: maxVus,
  });
  const scenarios = {};
  if (p.mix > 0)
    scenarios.mix = arrival("mix", p.mix, Math.max(10, p.mix * 2), Math.max(50, p.mix * 10));
  if (p.scan > 0)
    scenarios.scans = arrival("scan", p.scan, Math.max(5, p.scan * 3), Math.max(20, p.scan * 10));
  return scenarios;
}

/** Failure classes that mean an error in our code (strict in P5-11); the others are capacity or the run's own limits. */
export const CORRECTNESS = ["internal", "wrong-data", "broken-flow"];
export const FAILURE_CLASSES = [...CORRECTNESS, "overload", "limited"];

/**
 * What one failed request says about us.
 *  - `internal`: an action answered INTERNAL, or a page or route answered 500;
 *  - `wrong-data`: it answered 200 with someone else's or missing content;
 *  - `overload`: no answer (0), 502, 503, 504, or an action's own busy answer (UNAVAILABLE);
 *  - `limited`: 429 (a per-address limit: this run comes from one address);
 *  - `broken-flow`: anything else (a lost session, a redirect, a 404, a 200 with no readable answer).
 * @param {{ status: number, code?: string | null, wrongData?: boolean }} f
 */
export function failureClass(f) {
  if (f.wrongData) return "wrong-data";
  if (f.code === "INTERNAL" || f.status === 500) return "internal";
  if (f.status === 0 || f.status === 502 || f.status === 503 || f.status === 504) return "overload";
  if (f.code === "UNAVAILABLE") return "overload";
  if (f.status === 429) return "limited";
  return "broken-flow";
}

/**
 * Whether a page shows load shop `index` by name. "Load Shop 1" must not be satisfied by "Load Shop 10".
 * @param {string} html @param {number} index
 */
export function showsLoadShop(html, index) {
  const name = `Load Shop ${String(index)}`;
  const text = String(html);
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    const next = text.charAt(at + name.length);
    if (!(next >= "0" && next <= "9")) return true;
  }
  return false;
}

/** ARCHITECTURE §12.1's guides, each read from k6's end-of-run metrics. */
const TARGETS = [
  {
    label: "actions p95",
    metric: "http_req_duration{kind:action}",
    stat: "p(95)",
    max: 300,
    unit: "ms",
  },
  {
    label: "actions p99",
    metric: "http_req_duration{kind:action}",
    stat: "p(99)",
    max: 800,
    unit: "ms",
  },
  {
    label: "pages p95",
    metric: "http_req_duration{kind:page}",
    stat: "p(95)",
    max: 800,
    unit: "ms",
  },
  { label: "failed requests", metric: "http_req_failed", stat: "rate", max: 0.005, unit: "%" },
  { label: "dropped iterations", metric: "dropped_iterations", stat: "count", max: 1, unit: "" },
];

const show = (value, unit) =>
  unit === "%" ? `${(value * 100).toFixed(2)}%` : `${String(Math.round(value))}${unit}`;

/**
 * One `k6-target:` line per guide: measured, target, met or missed. Never a verdict.
 * @param {Record<string, { values: Record<string, number> }>} m
 */
export function targetLines(m) {
  return TARGETS.map((t) => {
    const values = m[t.metric] ? m[t.metric].values : {};
    // k6 gives a submetric without one sample as zeros: no request of that kind, so nothing was measured.
    const value = t.stat !== "count" && values.count === 0 ? undefined : values[t.stat];
    const goal = `target < ${show(t.max, t.unit)}`;
    // k6 leaves dropped_iterations out when nothing was dropped.
    if (value === undefined)
      return t.metric === "dropped_iterations"
        ? `k6-target: ${t.label} 0 (${goal}) met`
        : `k6-target: ${t.label} not measured (${goal})`;
    return `k6-target: ${t.label} ${show(value, t.unit)} (${goal}) ${value < t.max ? "met" : "missed, recorded"}`;
  });
}

/** Submetrics (`http_req_duration{kind:action}`) reach the summary only when a threshold names them: these never fail. */
export const RECORDING_THRESHOLDS = {
  "http_req_duration{kind:action}": ["max>=0"],
  "http_req_duration{kind:page}": ["max>=0"],
};

/** @param {Record<string, number>} counts by failure class */
export function classLine(counts) {
  const part = (names) => names.map((c) => `${c} ${String(counts[c] || 0)}`).join(" ");
  return `k6-failures: ${part(FAILURE_CLASSES)}`;
}

/**
 * One failure, for the runner to list: when, which flow, what kind. Never a body, cookie or address.
 * @param {{ class: string, flow: string, status: number, code?: string | null, at: number }} f
 */
export function failureLine(f) {
  const code = f.code && /^[A-Z_]{1,64}$/.test(f.code) ? f.code : "none";
  return `k6-failure class=${f.class} flow=${f.flow} status=${String(f.status)} code=${code} at=${new Date(f.at).toISOString()}`;
}
