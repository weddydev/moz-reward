import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import {
  CLAIM_REFUSAL_CODES,
  GAME_REFUSAL_CODES,
  REFUSAL_CODES,
  REVEAL_REFUSAL_CODES,
  actionIdIn,
  actionOutcome,
  chunkPaths,
  flightInt,
  flightString,
  flightStrings,
  loadListingIds,
  routeOutcome,
} from "../../tests/load/lib/next-actions.js";

/** P2-16 step I: the plain-JS helpers the k6 scripts and sse-hold use to call server actions as a browser does. */
describe("[P2-16] next-actions (server actions from a load script)", () => {
  it("[P2-16] lists each JS chunk a page loads once, as an absolute /_next path", () => {
    const html = `<script src="/_next/static/chunks/abc12.js" async></script>
      <link rel="preload" href="/_next/static/chunks/abc12.js"/>
      self.__next_f.push([1,"static/chunks/0x~y-z.js"])
      <script src="/_next/static/chunks/def.css"></script>`;
    expect(chunkPaths(html)).toEqual([
      "/_next/static/chunks/abc12.js",
      "/_next/static/chunks/0x~y-z.js",
    ]);
  });

  it("[P2-16] finds an action's id by its export name (build output shape) and only that name", () => {
    const js =
      'x=(0,a.createServerReference)("7f584e63de772c9a605c4015439005d9ca772bca09",p.callServer,void 0,p.findSourceMapURL,"requestPointsAction"),' +
      'y=(0,a.createServerReference)("7f5ada304e13691f8382ccec1f22d66337a858a854",t.callServer,void 0,t.findSourceMapURL,"sendFeedbackAction")';
    expect(actionIdIn(js, "sendFeedbackAction")).toBe("7f5ada304e13691f8382ccec1f22d66337a858a854");
    expect(actionIdIn(js, "requestPointsAction")).toBe(
      "7f584e63de772c9a605c4015439005d9ca772bca09",
    );
    expect(actionIdIn(js, "requestPoints")).toBeNull();
    expect(actionIdIn("no actions here", "requestPointsAction")).toBeNull();
  });

  it("[P2-16] reads an action's answer: ok, a business refusal, or a failure", () => {
    expect(actionOutcome('0:{"a":"$@1"}\n1:{"ok":true,"data":{"requestId":"x"}}')).toEqual({
      kind: "ok",
      code: null,
    });
    expect(
      actionOutcome('1:{"ok":false,"error":{"code":"RATE_LIMITED","message":"Too many"}}'),
    ).toEqual({ kind: "refused", code: "RATE_LIMITED" });
    for (const code of REFUSAL_CODES)
      expect(actionOutcome(`1:{"ok":false,"error":{"code":"${code}","message":"m"}}`).kind).toBe(
        "refused",
      );
    // A session or input problem is the script's fault or a real regression: never counted as a refusal.
    for (const code of ["UNAUTHENTICATED", "FORBIDDEN", "VALIDATION", "INTERNAL", "UNAVAILABLE"])
      expect(actionOutcome(`1:{"ok":false,"error":{"code":"${code}","message":"m"}}`)).toEqual({
        kind: "failed",
        code,
      });
    expect(actionOutcome("<html>Bad gateway</html>")).toEqual({ kind: "failed", code: null });
    expect(actionOutcome("")).toEqual({ kind: "failed", code: null });
  });

  it("[P2-16] reads one string field from a flight body (uuid-like values only)", () => {
    const body =
      '1:{"ok":true,"data":{"requestId":"0193a1b2-0000-7000-8000-00000000abcd","status":"pending"}}';
    expect(flightString(body, "requestId")).toBe("0193a1b2-0000-7000-8000-00000000abcd");
    expect(flightString(body, "status")).toBe("pending");
    expect(flightString(body, "missing")).toBeNull();
    expect(flightString('1:{"status":"a\\"b"}', "status")).toBeNull();
  });
});

/** P3-14 step K (criterion 3): the smoke's claim flow (security design check 9 Dec, findings 1 and 6). */
describe("[P3-14] next-actions: offer claims under load", () => {
  it("[P3-14] a claim's business answers are refusals; NOT_FOUND (an offer the member never got) is a failure", () => {
    const answer = (code: string) => `1:{"ok":false,"error":{"code":"${code}","message":"m"}}`;
    for (const code of ["CONFLICT", "LIMIT_REACHED", "RATE_LIMITED"])
      expect(actionOutcome(answer(code), CLAIM_REFUSAL_CODES)).toEqual({ kind: "refused", code });
    for (const code of ["NOT_FOUND", "PLAN_RESTRICTED", "FORBIDDEN", "INTERNAL"])
      expect(actionOutcome(answer(code), CLAIM_REFUSAL_CODES)).toEqual({ kind: "failed", code });
    expect(actionOutcome('1:{"ok":true,"data":{}}', CLAIM_REFUSAL_CODES).kind).toBe("ok");
    // The default list is unchanged for the other flows.
    expect(actionOutcome(answer("NOT_FOUND")).kind).toBe("refused");
  });

  it("[P3-14] reads every distinct value of a field, in page order", () => {
    const a = "0199d3e0-0000-7000-8000-0000000000a1";
    const b = "0199d3e0-0000-7000-8000-0000000000b2";
    const body = `1:["$","li",null,{"offerId":"${a}"}]\n2:{"offerId":"${b}","x":1}\n3:{"offerId":"${a}"}`;
    expect(flightStrings(body, "offerId")).toEqual([a, b]);
    expect(flightStrings(body, "missing")).toEqual([]);
    expect(flightStrings("", "offerId")).toEqual([]);
  });

  it("[P3-14] reads a field from a page's HTML, where the flight sits in escaped self.__next_f.push strings", () => {
    const [a, b, decoy] = [randomUUID(), randomUUID(), randomUUID()];
    // As Next writes it: each chunk JSON-encoded into a push call (quotes become \", `<` becomes \u003c), one
    // flight row split across two pushes.
    const push = (chunk: string) =>
      `<script>self.__next_f.push([1,${JSON.stringify(chunk).replace(/</g, "\\u003c")}])</script>`;
    const html = [
      "<script>(self.__next_f=self.__next_f||[]).push([0])</script>",
      `<div data-x='{"offerId":"${decoy}"}'></div>`,
      push(`1:["$","li",null,{"offerId":"${a}","title":"<b>£5 off</b>"}]\n2:{"offer`),
      push(`Id":"${b}","status":"pending"}\n3:{"offerId":"${a}"}\n`),
    ].join("");
    expect(html).toContain(`\\"offerId\\":\\"${a}\\"`);
    expect(flightStrings(html, "offerId")).toEqual([a, b]);
    expect(flightString(html, "status")).toBe("pending");
    expect(flightStrings(html, "missing")).toEqual([]);
  });
});

describe("[P4-10] next-actions: the Market and the game under load (step F, criterion 3)", () => {
  it("[P4-10] reads a whole-number field (a game's seed) from a flight body; strings and fractions are not one", () => {
    const body = `1:{"ok":true,"data":{"sessionId":"${randomUUID()}","seed":-1234567,"eligible":false,"threshold":null}}`;
    expect(flightInt(body, "seed")).toBe(-1234567);
    expect(flightInt('1:{"seed":42}', "seed")).toBe(42);
    expect(flightInt('1:{"seed":"42"}', "seed")).toBeNull();
    expect(flightInt('1:{"seed":4.5}', "seed")).toBeNull();
    expect(flightInt(body, "missing")).toBeNull();
  });

  it("[P4-10] finds the load listings a Market page links to (fixed load ids only, each once, in page order)", () => {
    const a = "10ad5eed-0007-7000-8000-000000000000";
    const b = "10ad5eed-0007-7000-8000-00000000003b";
    const html = `<a href="/market/${a}"></a><a href="/market/${randomUUID()}"></a><a href="/market/${b}"></a>
      <a href="/market/${a}"></a><a href="/market/10ad5eed-0001-7000-8000-000000000001"></a>`;
    expect(loadListingIds(html)).toEqual([a, b]);
    expect(loadListingIds("")).toEqual([]);
  });

  it("[P4-10] a JSON route's answer: 200 with data is ok; the reveal's limits and conflicts are refusals; INTERNAL fails", () => {
    expect(
      routeOutcome(200, '{"data":{"e164":"+442079460001","display":"020 7946 0001"}}'),
    ).toEqual({
      kind: "ok",
      code: null,
    });
    for (const code of ["RATE_LIMITED", "CONFLICT", "LIMIT_REACHED"]) {
      expect(REVEAL_REFUSAL_CODES).toContain(code);
      expect(
        routeOutcome(
          429,
          `{"ok":false,"error":{"code":"${code}","message":"x","reason":"DAILY_LIMIT"}}`,
        ),
      ).toEqual({ kind: "refused", code });
    }
    expect(routeOutcome(500, '{"ok":false,"error":{"code":"INTERNAL","message":"x"}}')).toEqual({
      kind: "failed",
      code: "INTERNAL",
    });
    // A security check asked for means the smoke revealed more listings than it should: a failure, not a refusal.
    expect(
      routeOutcome(400, '{"ok":false,"error":{"code":"VALIDATION","reason":"TURNSTILE_REQUIRED"}}'),
    ).toEqual({ kind: "failed", code: "VALIDATION" });
    expect(routeOutcome(404, '{"ok":false,"error":{"code":"NOT_FOUND"}}').kind).toBe("failed");
    expect(routeOutcome(200, "<html>proxy</html>")).toEqual({ kind: "failed", code: null });
    expect(routeOutcome(502, "")).toEqual({ kind: "failed", code: null });
  });

  it("[P4-10] a game's start/submit refusals are its rate limits only", () => {
    expect([...GAME_REFUSAL_CODES].sort()).toEqual(["LIMIT_REACHED", "RATE_LIMITED"]);
    expect(
      actionOutcome('0:{"ok":false,"error":{"code":"RATE_LIMITED"}}', GAME_REFUSAL_CODES).kind,
    ).toBe("refused");
    expect(
      actionOutcome('0:{"ok":false,"error":{"code":"FORBIDDEN"}}', GAME_REFUSAL_CODES).kind,
    ).toBe("failed");
  });
});
