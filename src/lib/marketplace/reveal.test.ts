import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REVEAL_LIMITS,
  REVEAL_MESSAGES,
  REVEAL_PATH,
  revealIpDayMax,
  revealRefusal,
  revealSignInPath,
} from "./reveal";

describe("[P4-03] reveal number: the definer's refusals as answers", () => {
  it("maps every non-ok outcome to a code, a reason the card acts on and UK-English words", () => {
    expect(revealRefusal("adult_required")).toEqual({
      code: "FORBIDDEN",
      reason: "ADULT_REQUIRED",
      message: REVEAL_MESSAGES.adult,
    });
    expect(revealRefusal("forbidden")).toEqual({
      code: "FORBIDDEN",
      message: REVEAL_MESSAGES.forbidden,
    });
    expect(revealRefusal("not_found")).toEqual({
      code: "NOT_FOUND",
      message: REVEAL_MESSAGES.gone,
    });
    expect(revealRefusal("own")).toEqual({
      code: "CONFLICT",
      reason: "OWN",
      message: REVEAL_MESSAGES.own,
    });
    expect(revealRefusal("ended")).toEqual({
      code: "CONFLICT",
      reason: "ENDED",
      message: "This listing has ended.",
    });
    expect(revealRefusal("hidden")).toEqual({
      code: "CONFLICT",
      reason: "HIDDEN",
      message: "The seller has hidden their number.",
    });
    expect(revealRefusal("limit")).toEqual({
      code: "RATE_LIMITED",
      reason: "DAILY_LIMIT",
      message: "You can reveal 20 numbers a day. Please try again tomorrow.",
    });
  });

  it("an unknown outcome is never an answer (the route treats it as unexpected)", () => {
    expect(() => revealRefusal("ok" as never)).toThrow(/unexpected reveal outcome/);
    expect(() => revealRefusal("surprise" as never)).toThrow(/unexpected reveal outcome/);
  });

  it("limits match the brief and SECURITY §6: 20 a day, Turnstile from the 6th, 60 per IP a day", () => {
    expect(REVEAL_LIMITS.perDay).toBe(20);
    expect(REVEAL_LIMITS.turnstileAfter).toBe(5);
    expect(REVEAL_LIMITS.ipPerDay).toBe(60);
    expect(REVEAL_LIMITS.burst).toEqual({ max: 10, windowSec: 60 });
    expect(REVEAL_LIMITS.ipHour).toEqual({ max: 100, windowSec: 3600 });
  });

  it("the per-IP daily cap: a real address 60, the shared unknown bucket a quarter, none without a proxy", () => {
    expect(revealIpDayMax("203.0.113.7")).toBe(60);
    expect(revealIpDayMax("2001:db8::1")).toBe(60);
    expect(revealIpDayMax("unknown")).toBe(15);
    expect(revealIpDayMax("local")).toBe(0);
  });
});

describe("[P4-03] reveal number: the visitor's sign-in link (§9 SHOULD 4)", () => {
  it("is built only from a validated listing id, back to the listing", () => {
    const id = "0b9a3c4e-1f2d-4a5b-8c6d-7e8f9a0b1c2d";
    expect(revealSignInPath(id)).toBe(`/sign-in?returnTo=${encodeURIComponent(`/market/${id}`)}`);
  });

  it("anything that isn't a uuid goes back to the Market, never into the link", () => {
    for (const bad of [
      "../admin",
      "x?y=1",
      "//evil.example",
      "",
      "0b9a3c4e-1f2d-4a5b-8c6d-7e8f9a0b1c2d/x",
    ]) {
      expect(revealSignInPath(bad)).toBe(`/sign-in?returnTo=${encodeURIComponent("/market")}`);
    }
  });
});

describe("[P4-03] reveal number: never cached by the service worker (plan §3.5)", () => {
  it("the worker's fetch handler leaves every non-GET request alone, so the reveal POST never reaches a cache", () => {
    const sw = readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
    const handler = sw.slice(sw.indexOf('sw.addEventListener("fetch"'));
    expect(handler).toMatch(
      /^sw\.addEventListener\("fetch"[\s\S]{0,200}if \(req\.method !== "GET"\) return;/,
    );
    expect(REVEAL_PATH).toBe("/api/market/reveal");
  });
});
