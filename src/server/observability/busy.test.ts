import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * C-209 (P2-16, security design check 8 Dec): a decision answered busy is logged (ids + sqlstate, never the raw
 * pg error), sent to Sentry at most once per shop per 5 min under one fingerprint (the shops remembered for that
 * are capped), and a burst of busy answers (from any shops, one included) raises the developers' `error.unexpected`
 * alert once per window.
 */

const h = vi.hoisted(() => {
  const scope = {
    setFingerprint: vi.fn(),
    setTag: vi.fn(),
    setContext: vi.fn(),
    setExtra: vi.fn(),
  };
  return {
    scope,
    captureMessage: vi.fn(),
    captureException: vi.fn(),
    raiseAlert: vi.fn(),
    warn: vi.fn(),
    child: vi.fn(),
  };
});

vi.mock("@sentry/node", () => ({
  isInitialized: () => true,
  withScope: (fn: (s: typeof h.scope) => void) => {
    fn(h.scope);
  },
  captureMessage: h.captureMessage,
  captureException: h.captureException,
}));
vi.mock("@/server/ops/alerts", () => ({ raiseAlert: h.raiseAlert }));
vi.mock("@/server/log", () => ({
  requestLogger: (requestId: string, fields: Record<string, unknown>) => {
    h.child(requestId, fields);
    return { warn: h.warn };
  },
}));

const { BUSY_ALERT, BUSY_SENTRY_WINDOW_MS, MAX_TRACKED_SHOPS, captureBusy, resetBusyReports } =
  await import("./busy");

const SHOP_A = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const SHOP_B = "6f1f2b0e-7c11-4c39-9a51-0b5f6c1e6a4e";
const report = (shopId = SHOP_A, sqlstate = "55P03") => ({
  action: "requests.approve",
  shopId,
  sqlstate,
  requestId: "req-1",
  group: "decisions",
});

beforeEach(() => {
  resetBusyReports();
  vi.clearAllMocks();
});

describe("[P2-16] C-209: captureBusy", () => {
  it("[P2-16] C-209: the warn line carries ids and `sqlstate` only (never `code`, never the pg error)", () => {
    captureBusy(report(), 1_000);
    expect(h.child).toHaveBeenCalledWith("req-1", { action: "requests.approve" });
    expect(h.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = h.warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toEqual({ shopId: SHOP_A, sqlstate: "55P03" });
    expect(Object.keys(fields)).not.toContain("code");
    expect(Object.keys(fields)).not.toContain("err");
    expect(typeof message).toBe("string");
  });

  it("[P2-16] C-209: the Sentry warning has a fixed fingerprint, ids and sqlstate, no exception or query", () => {
    captureBusy(report(SHOP_A, "57014"), 1_000);
    expect(h.captureException).not.toHaveBeenCalled();
    expect(h.captureMessage).toHaveBeenCalledTimes(1);
    expect(h.captureMessage.mock.calls[0]?.[1]).toBe("warning");
    expect(h.scope.setFingerprint).toHaveBeenCalledWith(["db-busy", "decisions"]);
    const tags = Object.fromEntries(h.scope.setTag.mock.calls as [string, string][]);
    expect(tags).toEqual({
      where: "requests.approve",
      sqlstate: "57014",
      shop_id: SHOP_A,
      request_id: "req-1",
    });
    expect(h.scope.setContext).not.toHaveBeenCalled();
    expect(h.scope.setExtra).not.toHaveBeenCalled();
    const sent = JSON.stringify([h.captureMessage.mock.calls, h.scope.setTag.mock.calls]);
    expect(sent).not.toMatch(/query|parameters|INSERT|receipt/i);
  });

  it("[P2-16] C-209: at most one Sentry warning per shop per 5 min; each answer is still logged", () => {
    captureBusy(report(SHOP_A), 0);
    captureBusy(report(SHOP_A), 1_000);
    captureBusy(report(SHOP_A), BUSY_SENTRY_WINDOW_MS - 1);
    captureBusy(report(SHOP_B), 2_000);
    expect(h.captureMessage).toHaveBeenCalledTimes(2);
    captureBusy(report(SHOP_A), BUSY_SENTRY_WINDOW_MS);
    expect(h.captureMessage).toHaveBeenCalledTimes(3);
    expect(h.warn).toHaveBeenCalledTimes(5);
  });

  it("[P2-16] C-209: 20 busy answers in 5 min, even from one shop, raise error.unexpected once per window", () => {
    // Total busy answers count (security review LOW 2, 8 Dec): one shop's queue that long is worth a look too.
    for (let i = 0; i < BUSY_ALERT.count - 1; i++) captureBusy(report(SHOP_A), i);
    expect(h.raiseAlert).not.toHaveBeenCalled();
    captureBusy(report(SHOP_A), 100);
    expect(h.raiseAlert).toHaveBeenCalledTimes(1);
    expect(h.raiseAlert).toHaveBeenCalledWith({
      kind: "error.unexpected",
      category: "ops",
      detail: { where: "actions busy", busy: BUSY_ALERT.count, windowMin: 5 },
    });
    // The rest of the window adds nothing; the next window's burst (other shops too) alerts again.
    for (let i = 0; i < 50; i++) captureBusy(report(SHOP_B), 200 + i);
    expect(h.raiseAlert).toHaveBeenCalledTimes(1);
    const next = 100 + BUSY_ALERT.windowMs;
    for (let i = 0; i < BUSY_ALERT.count; i++)
      captureBusy(report(i % 2 ? SHOP_A : SHOP_B), next + i);
    expect(h.raiseAlert).toHaveBeenCalledTimes(2);
  });

  it("[P2-16] C-209: the remembered shops are capped; a new shop past the cap gets no Sentry warning until entries expire", () => {
    const shop = (i: number) => `shop-${String(i)}`;
    for (let i = 0; i < MAX_TRACKED_SHOPS; i++) captureBusy(report(shop(i)), i);
    expect(h.captureMessage).toHaveBeenCalledTimes(MAX_TRACKED_SHOPS);
    // Full and nothing expired: a new shop is logged but not sent (and not remembered).
    captureBusy(report(shop(MAX_TRACKED_SHOPS)), MAX_TRACKED_SHOPS);
    expect(h.captureMessage).toHaveBeenCalledTimes(MAX_TRACKED_SHOPS);
    expect(h.warn).toHaveBeenCalledTimes(MAX_TRACKED_SHOPS + 1);
    // Once the first entries pass the window, the sweep frees room and the new shop is sent.
    captureBusy(report(shop(MAX_TRACKED_SHOPS)), BUSY_SENTRY_WINDOW_MS + 10);
    expect(h.captureMessage).toHaveBeenCalledTimes(MAX_TRACKED_SHOPS + 1);
  });

  it("[P5-11] C-209: other actions are grouped by name, with or without a shop, and don't hide each other", () => {
    const other = (action: string, shopId?: string) => ({
      action,
      sqlstate: "57014",
      requestId: "req-2",
      ...(shopId ? { shopId } : {}),
    });
    captureBusy(report(SHOP_A), 0);
    captureBusy(other("offers.create", SHOP_A), 1);
    captureBusy(other("join.shop"), 2);
    captureBusy(other("join.shop"), 3); // same action, no shop: throttled
    captureBusy(other("flags.set"), 4);
    expect(h.scope.setFingerprint.mock.calls).toEqual([
      [["db-busy", "decisions"]],
      [["db-busy", "offers.create"]],
      [["db-busy", "join.shop"]],
      [["db-busy", "flags.set"]],
    ]);
    expect(h.warn).toHaveBeenCalledTimes(5);
    expect(h.warn.mock.calls[2]?.[0]).toEqual({ sqlstate: "57014" });
    const tags = h.scope.setTag.mock.calls as [string, string][];
    expect(tags.filter(([k]) => k === "shop_id")).toHaveLength(2);
  });

  it("[P2-16] C-209: 20 busy answers spread over more than 5 min raise no alert", () => {
    const step = Math.ceil(BUSY_ALERT.windowMs / (BUSY_ALERT.count - 1)) + 1;
    for (let i = 0; i < BUSY_ALERT.count * 3; i++) captureBusy(report(SHOP_A), i * step);
    expect(h.raiseAlert).not.toHaveBeenCalled();
  });
});
