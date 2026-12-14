// What a load script reports about a failed check (P2-16 step K): one line per failure, `k6-fail flow=<flow>
// status=<n>[ code=<APP_ERROR_CODE>][ to=<redirect path>][ error=<k6 error code>]`, never a cookie, body or header,
// so a failed run says *why* (the first staging smoke, step M, had 11.75% non-200s and no status codes). The gate
// tallies the lines (`tallyFailLines`). Also the smoke's pacing (`meanPauseSec`). Pure functions: k6 and Node both
// import this file; unit test scripts/lib/load-report.test.ts.

/** Lines one VU prints at most (then one `k6-fail-capped` line); the gate's tally says how many VUs were capped. */
export const FAIL_LINES_PER_VU = 50;
/** Lines per flow the gate keeps in the saved log (the tally counts them all). */
export const KEPT_PER_FLOW = 20;
const PATH_MAX = 200;
const CODE_RE = /^[A-Z0-9_]{1,64}$/;

/**
 * A redirect's target as a path on `baseUrl`'s host, cut to its first two segments and without query or fragment
 * (they may carry a token or a returnTo); `external` for another host, `none` when there is no Location. Unusual
 * characters become `_`.
 * @param {string | undefined | null} location @param {string} baseUrl
 * @returns {string}
 */
export function redirectPath(location, baseUrl) {
  const loc = String(location || "");
  if (loc === "") return "none";
  const base = String(baseUrl).replace(/\/+$/, "");
  let rest;
  if (loc.startsWith("/") && !loc.startsWith("//")) rest = loc;
  else if (loc.startsWith(`${base}/`)) rest = loc.slice(base.length);
  else return "external";
  // First two segments only (security review L2): a path that carries a token (invite, magic link) is never logged.
  const path = (rest.split(/[?#]/)[0] || "/").split("/").slice(0, 3).join("/");
  return path.replace(/[^A-Za-z0-9/_.~%-]/g, "_").slice(0, PATH_MAX);
}

/**
 * @param {{ flow: string, status: number, code?: string | null, to?: string, error?: number }} f
 * @returns {string}
 */
export function failLine(f) {
  let line = `k6-fail flow=${f.flow} status=${String(f.status)}`;
  if (f.code !== undefined)
    line += ` code=${f.code === null ? "none" : CODE_RE.test(f.code) ? f.code : "invalid"}`;
  if (f.to !== undefined) line += ` to=${f.to}`;
  if (f.error !== undefined && f.error !== 0) line += ` error=${String(f.error)}`;
  return line;
}

const LINE_RE = /k6-fail (flow=[a-z-]+ status=\d+[^"\n]*)/;

/**
 * Tally of the `k6-fail` lines in a k6 log (most frequent first), the log with at most KEPT_PER_FLOW failure lines
 * per flow, and how many VUs hit FAIL_LINES_PER_VU.
 * @param {string} log
 * @returns {{ tally: string[], kept: string, cappedVus: number }}
 */
export function tallyFailLines(log) {
  const counts = new Map();
  const perFlow = new Map();
  const kept = [];
  let cappedVus = 0;
  for (const line of String(log).split("\n")) {
    if (line.includes("k6-fail-capped")) {
      cappedVus += 1;
      continue;
    }
    const m = LINE_RE.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    const key = m[1].trim();
    counts.set(key, (counts.get(key) || 0) + 1);
    const flow = key.split(" ")[0];
    const n = (perFlow.get(flow) || 0) + 1;
    perFlow.set(flow, n);
    if (n <= KEPT_PER_FLOW) kept.push(line);
  }
  const tally = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([key, n]) => `${String(n)} × ${key}`);
  return { tally, kept: kept.join("\n"), cappedVus };
}

/**
 * Mean pause (s) after each request so `vus` closed-loop VUs offer about `rps` requests a second (Little's law,
 * the response time left out: a slow server lowers the rate a little, never raises it).
 * @param {number} vus @param {number} rps
 * @returns {number}
 */
export function meanPauseSec(vus, rps) {
  if (!(vus > 0) || !(rps > 0)) return 0;
  return vus / rps;
}

/**
 * P2-16 step N (design check 7 Dec, point 8): a run against the load-test exemption must leave from exactly that
 * IPv4. `body` is Cloudflare's `/cdn-cgi/trace` answer for this client (its `ip=` line is the address Cloudflare
 * sends the app as CF-Connecting-IP). Returns null when they match, else why (never the addresses themselves).
 * @param {string} expected @param {string | null | undefined} body
 * @returns {string | null}
 */
export function sourceIpProblem(expected, body) {
  const line = String(body || "")
    .split("\n")
    .find((l) => l.startsWith("ip="));
  if (!line) return "load-test IP check: Cloudflare's trace gave no address; not starting the load";
  return line.slice(3).trim() === String(expected).trim()
    ? null
    : "load-test IP check: this run leaves from another address than LOAD_TEST_IP (IPv6, VPN or a changed IP); not starting the load";
}

/**
 * The smoke's end-of-run lines (P3-14 step K; tests/load/smoke.js `handleSummary`): claims, and since P4-10 step F
 * Market reveals and scored games, by outcome (the gate reads each `ok` to tell a proven flow from one that only met
 * refusals), request totals, failed thresholds. Counts only.
 * @param {Record<string, { values: Record<string, number>, thresholds?: Record<string, { ok: boolean }> }>} m
 * @returns {string[]}
 */
export function smokeSummaryLines(m) {
  const v = (name, stat) =>
    m[name] && m[name].values[stat] !== undefined ? m[name].values[stat] : 0;
  const failed = Object.keys(m).filter(
    (k) => m[k].thresholds && Object.values(m[k].thresholds).some((t) => !t.ok),
  );
  return [
    ...["claims", "reveals", "games"].map(
      (flow) =>
        `k6-${flow}: ok ${String(v(`${flow}_ok`, "count"))} refused ${String(v(`${flow}_refused`, "count"))} failed ${String(
          v(`${flow}_failed`, "count"),
        )}`,
    ),
    `k6-totals: requests ${String(v("http_reqs", "count"))} rate ${v("http_reqs", "rate").toFixed(1)}/s failed ${(
      v("http_req_failed", "rate") * 100
    ).toFixed(2)}%`,
    `k6-thresholds: ${failed.length === 0 ? "all passed" : `failed ${failed.join(", ")}`}`,
  ];
}
