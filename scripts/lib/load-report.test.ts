import { describe, expect, it } from "vitest";
import {
  FAIL_LINES_PER_VU,
  failLine,
  meanPauseSec,
  redirectPath,
  smokeSummaryLines,
  sourceIpProblem,
  tallyFailLines,
} from "../../tests/load/lib/load-report.js";

/**
 * P2-16 step K: the first staging smoke (step M) failed with 11.75% non-200s whose status codes nobody could see.
 * Each failed check now prints one line (flow, status, app error code, redirect path; never a cookie, body or
 * header), and the gate tallies them. The smoke paces each VU so 200 VUs offer the launch peak, not "as fast as
 * the server answers" (DECISIONS "P2-16 K").
 */
describe("[P2-16] load-report (k6 failure lines and pacing)", () => {
  const BASE = "https://staging.example.com";

  it("[P2-16] a redirect is reported as its path only: no query, fragment or other host", () => {
    expect(redirectPath("/staff/sign-in?returnTo=%2Fadmin%2Fsystem", BASE)).toBe("/staff/sign-in");
    expect(redirectPath(`${BASE}/staff/security#x`, BASE)).toBe("/staff/security");
    expect(redirectPath("https://evil.example/x", BASE)).toBe("external");
    expect(redirectPath("//evil.example/x", BASE)).toBe("external");
    expect(redirectPath(`${BASE}.evil.example/x`, BASE)).toBe("external");
    expect(redirectPath("", BASE)).toBe("none");
    expect(redirectPath(undefined, BASE)).toBe("none");
    expect(redirectPath(`/${"a".repeat(300)}`, BASE)).toHaveLength(200);
    expect(redirectPath('/a b"c\nd', BASE)).toBe("/a_b_c_d");
  });

  it("[P2-16] security review L2: a redirect path keeps its first two segments only (a token in the path is never logged)", () => {
    const token = "Abc123_-xyzAbc123_-xyzAbc123_-xyzAbc123_-xy";
    expect(redirectPath(`/staff/invite/${token}`, BASE)).toBe("/staff/invite");
    expect(redirectPath(`${BASE}/sign-in/link/${token}?x=1`, BASE)).toBe("/sign-in/link");
    expect(redirectPath("/a/b/c/d", BASE)).toBe("/a/b");
    expect(redirectPath("/staff/sign-in", BASE)).toBe("/staff/sign-in");
    expect(redirectPath("/staff/", BASE)).toBe("/staff/");
    expect(redirectPath("/", BASE)).toBe("/");
  });

  it("[P2-16] a failure line names the flow, status, code and redirect; a code that isn't an enum is dropped", () => {
    expect(failLine({ flow: "landing", status: 502 })).toBe("k6-fail flow=landing status=502");
    expect(failLine({ flow: "approve", status: 200, code: "UNAVAILABLE" })).toBe(
      "k6-fail flow=approve status=200 code=UNAVAILABLE",
    );
    expect(failLine({ flow: "approve", status: 200, code: null })).toBe(
      "k6-fail flow=approve status=200 code=none",
    );
    expect(failLine({ flow: "approve", status: 200, code: "secret value" })).toBe(
      "k6-fail flow=approve status=200 code=invalid",
    );
    expect(failLine({ flow: "admin-shops", status: 307, to: "/staff/sign-in" })).toBe(
      "k6-fail flow=admin-shops status=307 to=/staff/sign-in",
    );
    expect(failLine({ flow: "wallet", status: 0, error: 1050 })).toBe(
      "k6-fail flow=wallet status=0 error=1050",
    );
  });

  it("[P2-16] the gate tallies every line, keeps 20 per flow, and says when a VU hit its cap", () => {
    const log = [
      ...Array.from(
        { length: 25 },
        () => 'time="t" level=info msg="k6-fail flow=landing status=502" source=console',
      ),
      'time="t" level=info msg="k6-fail flow=approve status=200 code=UNAVAILABLE" source=console',
      'time="t" level=info msg="k6-fail flow=shop-landing status=429" source=console',
      'time="t" level=info msg="k6-fail flow=shop-landing status=429" source=console',
      'time="t" level=info msg="k6-fail-capped vu=7" source=console',
      "other output",
    ].join("\n");
    const t = tallyFailLines(log);
    expect(t.tally).toEqual([
      "25 × flow=landing status=502",
      "2 × flow=shop-landing status=429",
      "1 × flow=approve status=200 code=UNAVAILABLE",
    ]);
    expect(t.cappedVus).toBe(1);
    expect(t.kept.split("\n").filter((l) => l.includes("flow=landing"))).toHaveLength(20);
    expect(t.kept).toContain("other output");
    expect(FAIL_LINES_PER_VU).toBeGreaterThan(0);
  });

  it("[P2-16] the pause makes VUS offer the target rate (200 VUs at 30 req/s → 6.7 s per request)", () => {
    expect(meanPauseSec(200, 30)).toBeCloseTo(6.667, 2);
    expect(meanPauseSec(5, 30)).toBeCloseTo(0.167, 2);
    expect(meanPauseSec(0, 30)).toBe(0);
    expect(meanPauseSec(200, 0)).toBe(0);
  });
});

describe("[P2-16] load-test source IP check (step N, design check point 8)", () => {
  const trace = (ip: string): string => `fl=1\nh=staging.mozrewards.com\nip=${ip}\nts=1\n`;
  it("[P2-16] passes only when Cloudflare saw exactly LOAD_TEST_IP; the reason never names an address", () => {
    expect(sourceIpProblem("81.2.69.160", trace("81.2.69.160"))).toBeNull();
    for (const body of [trace("2a00:23c6::1"), trace("81.2.69.161"), "", null, "no ip here"]) {
      const why = sourceIpProblem("81.2.69.160", body);
      expect(why).toMatch(/^load-test IP check: .*not starting the load$/);
      expect(why).not.toMatch(/\d+\.\d+\.\d+\.\d+|2a00/);
    }
  });
});

/** P3-14 step K: the smoke's own end-of-run lines (claims proven or not; security design check 9 Dec, finding 6). */
describe("[P3-14] smoke summary lines", () => {
  const metric = (values: Record<string, number>, thresholds?: Record<string, { ok: boolean }>) =>
    thresholds ? { values, thresholds } : { values };

  it("[P3-14] counts claims by outcome, the request totals and any failed threshold", () => {
    const lines = smokeSummaryLines({
      claims_ok: metric({ count: 12 }),
      claims_refused: metric({ count: 40 }),
      http_reqs: metric({ count: 5000, rate: 29.94 }),
      http_req_failed: metric({ rate: 0.0012 }, { "rate<0.005": { ok: true } }),
      checks: metric({ rate: 0.99 }, { "rate>0.995": { ok: false } }),
    });
    expect(lines).toEqual([
      "k6-claims: ok 12 refused 40 failed 0",
      "k6-reveals: ok 0 refused 0 failed 0",
      "k6-games: ok 0 refused 0 failed 0",
      "k6-totals: requests 5000 rate 29.9/s failed 0.12%",
      "k6-thresholds: failed checks",
    ]);
  });

  it("[P3-14] a claim's failure line carries flow, status and code only: never the answer's body (a live code; finding 7)", () => {
    const f = { flow: "claim", status: 200, code: "INTERNAL", body: '{"code":"483920"}' };
    const line = failLine(f);
    expect(line).toBe("k6-fail flow=claim status=200 code=INTERNAL");
    expect(line).not.toMatch(/483920/);
  });

  it("[P3-14] a run with no claim metrics says ok 0 (never a pass by omission)", () => {
    expect(smokeSummaryLines({})).toEqual([
      "k6-claims: ok 0 refused 0 failed 0",
      "k6-reveals: ok 0 refused 0 failed 0",
      "k6-games: ok 0 refused 0 failed 0",
      "k6-totals: requests 0 rate 0.0/s failed 0.00%",
      "k6-thresholds: all passed",
    ]);
  });
});

/** P4-10 step F (criterion 3): the Market reveal and the game score submit are proven the same way as claims. */
describe("[P4-10] smoke summary lines: reveals and games", () => {
  it("[P4-10] counts reveals and scored games by outcome, after the claims", () => {
    const m = (count: number) => ({ values: { count } });
    expect(
      smokeSummaryLines({
        reveals_ok: m(90),
        reveals_refused: m(700),
        reveals_failed: m(1),
        games_ok: m(300),
        games_failed: m(2),
      }).slice(1, 3),
    ).toEqual(["k6-reveals: ok 90 refused 700 failed 1", "k6-games: ok 300 refused 0 failed 2"]);
  });

  it("[P4-10] a reveal's failure line never carries the number it revealed", () => {
    const f = { flow: "reveal", status: 500, code: "INTERNAL", body: '{"e164":"+442079460001"}' };
    const line = failLine(f);
    expect(line).toBe("k6-fail flow=reveal status=500 code=INTERNAL");
    expect(line).not.toMatch(/7946/);
  });
});
