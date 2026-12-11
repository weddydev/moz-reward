import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { mintCustomerScope } from "@/server/authz/scope";
import { observeQueries, testOwnerDb as db } from "@/server/db/client";
import { fraudFlags, outbox, pointRequests } from "@/server/db/schema";
import { flagRequestDistance } from "@/server/jobs/fraud-request-distance";
import { createAlerter } from "@/server/ops/alerts";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { requestPoints } from "@/server/services/point-requests";
import { makeMembership, makeProgramme, makeShop, makeUser } from "@/server/testing/factories";

/**
 * [P4-08] rule 10, request far from the shop (plan §2 rule 10 and "Location"; design check M5, M6, S4; human H2). The
 * position comes only with the customer's tap on that request; the request service measures the distance in JS from
 * the shop point it already loaded (no SQL distance in the request transaction), writes a `fraud:request-distance`
 * outbox row with the rounded distance only when it is over 3.0 km (accuracy ≤ 1 km), and keeps the coordinates
 * nowhere. Any error while measuring is "no position": the request is made, nothing else happens.
 */

/** A shop in central Manchester. */
const SHOP = { lng: -2.2426, lat: 53.4808 };
/** ~2 km away (Salford Quays side). */
const NEAR = { lat: 53.4808, lng: -2.2726, accuracy: 30 };
/** ~10 km away. */
const FAR = { lat: 53.39, lng: -2.2426, accuracy: 30 };
/** ~260 km away (London). */
const VERY_FAR = { lat: 51.5072, lng: -0.1276, accuracy: 20 };

const quiet = () => ({
  alerter: createAlerter({
    redis: limiterRedis,
    send: async () => {},
    windowMs: 1,
    keyPrefix: `t-${newId()}`,
  }),
});

async function member() {
  const shop = await makeShop({ status: "active", location: SHOP });
  await makeProgramme(shop.id, 1_000);
  const user = await makeUser();
  await makeMembership(user.id, shop.id);
  return { shop, user, scope: mintCustomerScope({ userId: user.id }) };
}

const distanceRows = (requestId: string) =>
  db()
    .select({ payload: outbox.payload })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "fraud"),
        eq(outbox.jobName, "request-distance"),
        sql`${outbox.payload} -> 'data' ->> 'requestId' = ${requestId}`,
      ),
    );

const ask = (m: Awaited<ReturnType<typeof member>>, position?: unknown, measure?: () => number) =>
  transaction(m.scope, (tx) =>
    requestPoints(
      m.scope,
      { shopId: m.shop.id, idempotencyKey: newId(), ...(position ? { position } : {}) },
      tx,
      new Date(),
      measure ? { measure } : {},
    ),
  );

describe("[P4-08] rule 10: the request service measures in JS and queues only far requests", () => {
  it("[P4-08] no position, a near one (≤ 3.0 km) and a vague one (accuracy > 1 km) write no outbox row", async () => {
    const a = await member();
    const none = await ask(a);
    expect(none.outcome).toBe("created");
    expect(await distanceRows(none.requestId)).toEqual([]);

    const b = await member();
    const near = await ask(b, NEAR);
    expect(await distanceRows(near.requestId)).toEqual([]);

    const c = await member();
    const vague = await ask(c, { ...FAR, accuracy: 1_001 });
    expect(await distanceRows(vague.requestId)).toEqual([]);
  });

  it("[P4-08] a far request (> 3.0 km) writes one row holding the request id and the rounded km only", async () => {
    const m = await member();
    const far = await ask(m, FAR);
    const rows = await distanceRows(far.requestId);
    expect(rows).toHaveLength(1);
    const data = (rows[0]?.payload as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(["distanceKm", "requestId"]);
    expect(data.requestId).toBe(far.requestId);
    expect(data.distanceKm).toBeGreaterThan(9);
    expect(data.distanceKm).toBeLessThan(11);
    expect(Math.round((data.distanceKm as number) * 10) / 10).toBe(data.distanceKm);
    // The coordinates are nowhere: not on the request row, not in the outbox.
    const text = JSON.stringify(rows);
    expect(text).not.toContain(String(FAR.lat));
    expect(text).not.toContain(String(FAR.lng));
  });

  it("[P4-08] the distance computation throws: the request is made, no outbox row, no flag (M6)", async () => {
    const m = await member();
    const r = await ask(m, FAR, () => {
      throw new Error("measure failed");
    });
    expect(r.outcome).toBe("created");
    expect(await distanceRows(r.requestId)).toEqual([]);
  });

  it("[P4-08] a malformed position is ignored, never refused (lat out of range, extra key)", async () => {
    const m = await member();
    const r = await ask(m, { lat: 91, lng: 0, accuracy: 5 });
    expect(r.outcome).toBe("created");
    expect(await distanceRows(r.requestId)).toEqual([]);
    const n = await member();
    const s = await ask(n, { ...FAR, address: "1 High St" });
    expect(await distanceRows(s.requestId)).toEqual([]);
  });

  it("[P4-08] no SQL distance call in the request transaction (query log)", async () => {
    const m = await member();
    const queries: string[] = [];
    const stop = observeQueries((q) => {
      queries.push(q);
    });
    try {
      await ask(m, FAR);
    } finally {
      stop();
    }
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.filter((q) => /\bst_[a-z]+\s*\(/i.test(q))).toEqual([]);
  });
});

describe("[P4-08] fraud:request-distance job", () => {
  const flagsOf = (requestId: string) =>
    db()
      .select()
      .from(fraudFlags)
      .where(
        and(
          eq(fraudFlags.rule, FRAUD_RULES.requestFarFromShop),
          eq(fraudFlags.entityId, requestId),
        ),
      );

  it("[P4-08] > 3 km flagged low, > 50 km medium; the flag holds the rounded km only; one flag per request", async () => {
    const m = await member();
    const far = await ask(m, FAR);
    const [row] = await distanceRows(far.requestId);
    const data = (row?.payload as { data: { requestId: string; distanceKm: number } }).data;
    await flagRequestDistance(data, m.scope, quiet());
    await flagRequestDistance(data, m.scope, quiet());
    const flags = await flagsOf(far.requestId);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      entity: "request",
      severity: "low",
      shopId: m.shop.id,
      subjectUserId: m.user.id,
      details: { shopId: m.shop.id, requestId: far.requestId, distanceKm: data.distanceKm },
    });

    const n = await member();
    const veryFar = await ask(n, VERY_FAR);
    const [row2] = await distanceRows(veryFar.requestId);
    await flagRequestDistance(
      (row2?.payload as { data: { requestId: string; distanceKm: number } }).data,
      n.scope,
      quiet(),
    );
    expect((await flagsOf(veryFar.requestId))[0]?.severity).toBe("medium");
  });

  it("[P4-08] another customer's scope can't flag a request it doesn't own; 3.0 km exactly is not flagged", async () => {
    const m = await member();
    const other = await member();
    const far = await ask(m, FAR);
    expect(
      await flagRequestDistance(
        { requestId: far.requestId, distanceKm: 10.2 },
        other.scope,
        quiet(),
      ),
    ).toEqual({ skipped: "not-visible" });
    expect(await flagsOf(far.requestId)).toEqual([]);
    expect(
      await flagRequestDistance({ requestId: far.requestId, distanceKm: 3 }, m.scope, quiet()),
    ).toEqual({ flagged: false });
    expect(await flagsOf(far.requestId)).toEqual([]);
  });

  it("[P4-08] the request row keeps no position", async () => {
    const m = await member();
    const far = await ask(m, FAR);
    const [row] = await db()
      .select()
      .from(pointRequests)
      .where(eq(pointRequests.id, far.requestId));
    const text = JSON.stringify(row);
    expect(text).not.toContain(String(FAR.lat));
    expect(text).not.toContain("accuracy");
  });
});
