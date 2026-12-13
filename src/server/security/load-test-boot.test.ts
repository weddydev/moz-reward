import { describe, expect, it, vi } from "vitest";
import { announceLoadTestExemption } from "./load-test-boot";

const IP = "81.2.69.160";
const NOW = Date.parse("2026-12-07T12:00:00Z");

describe("[P2-16] boot announcement of the load-test IP exemption (step N, F1)", () => {
  const deps = () => ({ warn: vi.fn(), sentry: vi.fn() });

  it("[P2-16] active: one warn line and one Sentry warning with the end time, never the address", () => {
    const d = deps();
    const e = { APP_ENV: "staging", LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: NOW + 3_600_000 };
    expect(announceLoadTestExemption(e, NOW, d)).toBe("active");
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(d.sentry).toHaveBeenCalledWith("Load-test IP exemption active", {
      until: "2026-12-07T13:00:00.000Z",
      scopes: ["shop-lookup", "offers-pages", "market-pages", "sse", "member-qr"],
    });
    expect(JSON.stringify([d.warn.mock.calls, d.sentry.mock.calls])).not.toContain(IP);
  });

  it("[P2-16] expired at boot: ignored and said so (no crash loop); unset: silent", () => {
    const d = deps();
    const e = { APP_ENV: "staging", LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: NOW - 1 };
    expect(announceLoadTestExemption(e, NOW, d)).toBe("expired");
    expect(d.sentry.mock.calls[0]?.[0]).toBe("Load-test IP exemption expired, ignored");
    const quiet = deps();
    expect(announceLoadTestExemption({ APP_ENV: "staging" }, NOW, quiet)).toBeNull();
    expect(quiet.warn).not.toHaveBeenCalled();
    expect(quiet.sentry).not.toHaveBeenCalled();
  });
});
