import { describe, expect, it } from "vitest";
import {
  backoffMs,
  classifyPushOutcome,
  MAX_PUSH_ATTEMPTS,
  RETRY_AFTER_CAP_MS,
  retryAfterMs,
} from "./push-status";

const now = new Date("2026-12-07T12:00:00Z");
const status = (s: number, retryAfter: string | null = null) =>
  ({ kind: "status", status: s, retryAfter }) as const;
const inMs = (ms: number) => new Date(now.getTime() + ms);

describe("[P3-07] push service answers (MUST 4)", () => {
  it("2xx is sent", () => {
    expect(classifyPushOutcome({ kind: "ok", status: 201 }, 1, now)).toEqual({ action: "sent" });
    expect(classifyPushOutcome(status(202), 1, now)).toEqual({ action: "sent" });
  });

  it.each([404, 410])("%s deletes the subscription", (s) => {
    expect(classifyPushOutcome(status(s), 1, now)).toEqual({ action: "gone" });
  });

  it("429 honours Retry-After in seconds or as a date, capped at an hour", () => {
    expect(classifyPushOutcome(status(429, "120"), 1, now)).toEqual({
      action: "retry",
      at: inMs(120_000),
    });
    expect(classifyPushOutcome(status(429, "Mon, 07 Dec 2026 12:05:00 GMT"), 1, now)).toEqual({
      action: "retry",
      at: inMs(300_000),
    });
    expect(classifyPushOutcome(status(429, "86400"), 1, now)).toEqual({
      action: "retry",
      at: inMs(RETRY_AFTER_CAP_MS),
    });
    // Missing or unreadable: the usual backoff.
    expect(classifyPushOutcome(status(429), 2, now)).toEqual({
      action: "retry",
      at: inMs(backoffMs(2)),
    });
    expect(classifyPushOutcome(status(429, "soon"), 1, now)).toEqual({
      action: "retry",
      at: inMs(backoffMs(1)),
    });
  });

  it.each([500, 502, 503, 504])("%s backs off, at most 5 attempts", (s) => {
    expect(classifyPushOutcome(status(s), 1, now)).toEqual({ action: "retry", at: inMs(30_000) });
    expect(classifyPushOutcome(status(s), 3, now)).toEqual({ action: "retry", at: inMs(120_000) });
    expect(classifyPushOutcome(status(s), MAX_PUSH_ATTEMPTS, now)).toEqual({
      action: "failed",
      alert: false,
      reason: "attempts exhausted",
    });
  });

  it("a timeout or network error backs off like a 5xx", () => {
    expect(classifyPushOutcome({ kind: "network" }, 1, now)).toEqual({
      action: "retry",
      at: inMs(30_000),
    });
    expect(classifyPushOutcome({ kind: "network" }, MAX_PUSH_ATTEMPTS, now).action).toBe("failed");
  });

  it.each([400, 401, 403, 413, 301, 302, 307, 308])(
    "%s: no retry, no delete, an ops alert (a 30x redirect is never followed)",
    (s) => {
      expect(classifyPushOutcome(status(s), 1, now)).toEqual({
        action: "failed",
        alert: true,
        reason: `status ${String(s)}`,
      });
    },
  );

  it("reads Retry-After strictly", () => {
    expect(retryAfterMs(null, now)).toBeNull();
    expect(retryAfterMs(" 5 ", now)).toBe(5_000);
    expect(retryAfterMs("-5", now)).toBeNull();
    expect(retryAfterMs("Mon, 07 Dec 2026 11:00:00 GMT", now)).toBe(0);
  });
});
