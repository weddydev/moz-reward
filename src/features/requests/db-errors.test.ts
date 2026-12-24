import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUSY_RETRY_AFTER_SEC } from "@/server/db/pg-error";
import { AppError, ERROR_MESSAGES } from "@/server/errors";

/**
 * C-209 (P2-16): a decision's database failures. Contention stays CONFLICT (the queue refreshes); a lock wait or
 * statement timeout answers busy (UNAVAILABLE, Retry-After 5 s, the form kept), never INTERNAL; anything else
 * is re-thrown to the template (INTERNAL).
 */

const captureBusy = vi.hoisted(() => vi.fn());
vi.mock("@/server/observability/busy", () => ({ captureBusy }));

const { decisionDbErrors, SHOP_BUSY } = await import("./db-errors");

const ctx = { action: "requests.approve", shopId: "shop-1", requestId: "req-1" };
const pgErr = (code: string): Error =>
  new Error("Failed query: insert into shop_receipt_counters …\nparams: secret", {
    cause: Object.assign(new Error("canceling statement"), {
      code,
      query: "insert into shop_receipt_counters",
      parameters: ["user-id", { shopName: "x" }],
    }),
  });

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

beforeEach(() => {
  captureBusy.mockClear();
});

describe("[P2-16] C-209: decisionDbErrors", () => {
  it("[P2-16] C-209: passes the result through", async () => {
    await expect(decisionDbErrors(() => Promise.resolve(7), ctx)).resolves.toBe(7);
  });

  it.each(["40001", "40P01"])(
    "[P2-16] C-209: %s answers CONFLICT, nothing reported",
    async (code) => {
      const err = await thrown(() => decisionDbErrors(() => Promise.reject(pgErr(code)), ctx));
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe("CONFLICT");
      expect(captureBusy).not.toHaveBeenCalled();
    },
  );

  it.each(["55P03", "57014"])(
    "[P2-16] C-209: %s answers UNAVAILABLE with the busy copy and Retry-After 5 s, reported with ids + sqlstate only",
    async (code) => {
      const err = await thrown(() =>
        decisionDbErrors(() => Promise.reject(pgErr(code)), { ...ctx, busyMessage: SHOP_BUSY }),
      );
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ code: "UNAVAILABLE", message: SHOP_BUSY, status: 503 });
      expect((err as AppError).retryAfterSec).toBe(BUSY_RETRY_AFTER_SEC);
      expect(BUSY_RETRY_AFTER_SEC).toBe(5);
      expect(captureBusy).toHaveBeenCalledTimes(1);
      expect(captureBusy).toHaveBeenCalledWith({
        action: "requests.approve",
        shopId: "shop-1",
        requestId: "req-1",
        sqlstate: code,
        group: "decisions",
      });
      expect(JSON.stringify(captureBusy.mock.calls)).not.toMatch(/query|parameters|params|user-id/);
    },
  );

  it("[P2-16] C-209: without a busy message (reject, reverse) the default UNAVAILABLE copy is used", async () => {
    const err = await thrown(() => decisionDbErrors(() => Promise.reject(pgErr("57014")), ctx));
    expect(err).toMatchObject({ code: "UNAVAILABLE", message: ERROR_MESSAGES.UNAVAILABLE });
    expect(SHOP_BUSY).toBe(
      "The shop is busy with other approvals, so nothing was recorded. Please try again in a few seconds.",
    );
  });

  it("[P2-16] C-209: other errors and AppErrors are re-thrown unchanged", async () => {
    for (const original of [pgErr("23505"), new Error("boom"), new AppError("VALIDATION")]) {
      expect(await thrown(() => decisionDbErrors(() => Promise.reject(original), ctx))).toBe(
        original,
      );
    }
    expect(captureBusy).not.toHaveBeenCalled();
  });
});
