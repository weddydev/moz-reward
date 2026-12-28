import { beforeEach, describe, expect, it, vi } from "vitest";

const raiseAlert = vi.hoisted(() => vi.fn());
vi.mock("@/server/ops/alerts", () => ({ raiseAlert }));
vi.mock("@/server/observability/sentry", () => ({ reportUnexpected: vi.fn() }));

const { countAuthRefusal, REFUSAL_ALERT, resetAuthRefusals } = await import("./refusals");
const { logBetterAuth } = await import("./logger");

const T0 = 1_000_000;
beforeEach(() => {
  resetAuthRefusals();
  raiseAlert.mockClear();
});
const refuse = (n: number, from: number, step = 1_000) => {
  for (let i = 0; i < n; i++) countAuthRefusal("origin", from + i * step);
};

describe("[P5-14] an alert when sign-in requests are refused in numbers", () => {
  it("[P5-14] stays quiet below the count, and when the refusals are spread out", () => {
    refuse(REFUSAL_ALERT.count - 1, T0);
    expect(raiseAlert).not.toHaveBeenCalled();
    resetAuthRefusals();
    refuse(REFUSAL_ALERT.count * 3, T0, REFUSAL_ALERT.windowMs / (REFUSAL_ALERT.count - 1));
    expect(raiseAlert).not.toHaveBeenCalled();
  });

  it("[P5-14] raises one alert at the count, then none until the quiet time is over", () => {
    refuse(REFUSAL_ALERT.count * 5, T0);
    expect(raiseAlert).toHaveBeenCalledTimes(1);
    expect(raiseAlert.mock.calls[0]?.[0]).toMatchObject({
      kind: "signin.refusals",
      category: "ops",
    });
    refuse(REFUSAL_ALERT.count, T0 + REFUSAL_ALERT.quietMs + 60_000);
    expect(raiseAlert).toHaveBeenCalledTimes(2);
  });

  it("[P5-14] counts Better Auth's refusals only, and never puts the address in the alert", () => {
    for (let i = 0; i < REFUSAL_ALERT.count; i++)
      logBetterAuth("error", "adapter failed", new Error("db down"));
    expect(raiseAlert).not.toHaveBeenCalled();
    for (let i = 0; i < REFUSAL_ALERT.count; i++)
      logBetterAuth("error", "Invalid origin: https://evil.example");
    expect(raiseAlert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(raiseAlert.mock.calls)).not.toContain("evil.example");
    expect(raiseAlert.mock.calls[0]?.[0]).toMatchObject({
      detail: { refused: 10, origin: 10, callback: 0, crossSite: 0, state: 0 },
    });
  });

  it("[P5-14] says how many refusals had each reason", () => {
    for (let i = 0; i < 7; i++) logBetterAuth("error", "Invalid origin: https://evil.example");
    logBetterAuth("error", "Invalid callbackURL: https://evil.example/x");
    logBetterAuth("error", "Blocked cross-site navigation login attempt");
    logBetterAuth("error", "State not found");
    expect(raiseAlert.mock.calls[0]?.[0]).toMatchObject({
      detail: { refused: 10, origin: 7, callback: 1, crossSite: 1, state: 1 },
    });
  });
});
