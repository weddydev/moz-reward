import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs } from "@/server/db/schema";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import type * as NotifyModule from "@/server/notifications/notify";
import { limiterRedis } from "@/server/security/rate-limit";
import { reserveRedeemAttempt, toldKey } from "@/server/security/redeem-guard";
import { confirmRedemption } from "@/server/services/redemptions";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/** The owners' notice fails once (a database error inside its transaction), then works. */
const failing = vi.hoisted(() => ({ times: 0 }));
vi.mock("@/server/notifications/notify", async (importOriginal) => {
  const real = await importOriginal<typeof NotifyModule>();
  return {
    ...real,
    notify: async (...args: Parameters<typeof real.notify>) => {
      if (failing.times > 0) {
        failing.times--;
        throw new Error("notice insert failed");
      }
      return real.notify(...args);
    },
  };
});

/**
 * P1-16 security review LOW 1 (P1-18): when the shop's guessing budget runs out, the owners are told once. If that
 * notice's transaction fails, the team member still gets the 429 (not a 500), and the shop's "told" flag is
 * shortened to 60 s (P2-16, P1 close security review LOW 3): a refusal after that tells the owners instead of 24 h
 * of silence, and refusals inside it don't retry the audit + notify transaction against a degraded database.
 */
describe("[P1-18] redeem paused notice failure", () => {
  it("[P2-16] a failed owner notice still answers 429 and is retried once the 60 s told flag lapses", async () => {
    const shop = await makeShop({ status: "active" });
    const [ownerUser, staffUser] = await Promise.all([makeUser(), makeUser()]);
    await Promise.all([
      makeStaff(shop.id, ownerUser.id, "owner"),
      makeStaff(shop.id, staffUser.id, "staff"),
    ]);
    const staff = mintShopScope({ userId: staffUser.id, shopId: shop.id, role: "staff" });
    // Spend the shop's whole budget straight through the guard (other team members' wrong codes), at the
    // weight the service's own attempt will have (no live codes: 2), so that one is refused too…
    for (let i = 0; i < 1_000; i++) {
      const d = await reserveRedeemAttempt({
        shopId: shop.id,
        staffId: `filler-${String(Math.floor(i / 4))}`,
        liveCodes: 0,
      });
      if (d.kind === "shop_exhausted") break;
    }
    // …and forget that refusal, so the service's next one is the shop's first.
    const told = toldKey(shop.id);
    expect(told).toBe(`${env().REDIS_KEY_PREFIX}redeem:shop:${shop.id}:told`);
    await limiterRedis().del(told);

    const audited = async () =>
      (
        await db()
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.action, "redemption.budget_exhausted"),
              eq(auditLogs.entityId, shop.id),
            ),
          )
      ).length;

    failing.times = 1;
    const first = await confirmRedemption(staff, "ZZZZZZ").catch((e: unknown) => e);
    expect(first).toBeInstanceOf(AppError);
    expect((first as AppError).code).toBe("RATE_LIMITED");
    expect((first as AppError).message).toMatch(/paused/);
    expect(await audited()).toBe(0); // the notice's transaction rolled back with its audit row
    const ttl = await limiterRedis().pttl(told);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000); // not deleted (each refusal would retry), not the 24 h window

    // Inside the 60 s: refused, and the failing transaction isn't tried again.
    failing.times = 1;
    const early = await confirmRedemption(staff, "ZZZZZZ").catch((e: unknown) => e);
    expect((early as AppError).code).toBe("RATE_LIMITED");
    expect(failing.times).toBe(1); // notify wasn't reached
    expect(await audited()).toBe(0);

    // The 60 s lapse (simulated): the next refusal is the shop's first again and tells the owners.
    failing.times = 0;
    await limiterRedis().pexpire(told, 1);
    await new Promise((r) => setTimeout(r, 5));
    const second = await confirmRedemption(staff, "ZZZZZZ").catch((e: unknown) => e);
    expect((second as AppError).code).toBe("RATE_LIMITED");
    expect(await audited()).toBe(1); // told now, once

    const third = await confirmRedemption(staff, "ZZZZZZ").catch((e: unknown) => e);
    expect((third as AppError).code).toBe("RATE_LIMITED");
    expect(await audited()).toBe(1);
  });
});
