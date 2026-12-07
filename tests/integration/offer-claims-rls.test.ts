import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type Scope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  adminMembers,
  memberships,
  offerClaims,
  offers,
  privateOffers,
  redemptionCodes,
  shops,
} from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-06 step B (plan docs/phases/P3-06-plan.md §3): the database's own walls on claims, claim codes, private offers and
 * admin removal. Raw SQL as the web role; no service rule helps here.
 */
const DENIED = "42501";
const CHECK = "23514";
const DAY = 86_400_000;

type PgError = { code?: string; constraint_name?: string };

async function pgError(run: () => Promise<unknown>): Promise<PgError> {
  try {
    await run();
  } catch (err) {
    const e = err as PgError & { cause?: PgError };
    return e.cause?.code ? e.cause : e;
  }
  return {};
}
const pgCode = async (run: () => Promise<unknown>) => (await pgError(run)).code;

const run = (scope: Scope, q: SQL) => withScope(scope, (tx) => tx.execute(q));

type Member = { userId: string; membershipId: string; scope: Scope };

async function member(shopId: string, adult = false): Promise<Member> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  await makeMembership(u.id, shopId);
  const [m] = await db().select().from(memberships).where(eq(memberships.userId, u.id));
  if (!m) throw new Error("no membership");
  return { userId: u.id, membershipId: m.id, scope: mintCustomerScope({ userId: u.id }) };
}

async function team(shopId: string, role: "owner" | "staff" = "staff") {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return { userId: u.id, scope: mintShopScope({ userId: u.id, shopId, role }) };
}

const claimSql = (id: string, offerId: string, shopId: string, membershipId: string) =>
  sql`INSERT INTO offer_claims (id, offer_id, shop_id, membership_id, seq)
      VALUES (${id}, ${offerId}, ${shopId}, ${membershipId}, 1)`;

async function claim(m: Member, offerId: string, shopId: string): Promise<string> {
  const id = newId();
  await run(m.scope, claimSql(id, offerId, shopId, m.membershipId));
  return id;
}

let hashes = 0;
async function code(m: Member, claimId: string, shopId: string): Promise<string> {
  const id = newId();
  hashes += 1;
  await run(
    m.scope,
    sql`INSERT INTO redemption_codes (id, shop_id, membership_id, offer_claim_id, code_hash, expires_at)
        VALUES (${id}, ${shopId}, ${m.membershipId}, ${claimId}, ${hashes.toString(16).padStart(64, "0")}, now())`,
  );
  return id;
}

const confirmSql = (codeId: string, userId: string) =>
  sql`UPDATE redemption_codes SET status = 'confirmed', confirmed_by = ${userId}, confirmed_at = now()
      WHERE id = ${codeId}`;

const claimedCount = async (offerId: string) =>
  (await db().select({ n: offers.claimedCount }).from(offers).where(eq(offers.id, offerId)))[0]?.n;

describe("[P3-06] offer_claims: who may claim", () => {
  it("[P3-06] a member claims once; the second is refused and counts nothing", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id);
    const m = await member(shop.id);
    await claim(m, offer, shop.id);
    const err = await pgError(() => claim(m, offer, shop.id));
    expect([err.code, err.constraint_name]).toEqual([CHECK, "offer_claims_limit"]);
    expect(await claimedCount(offer)).toBe(1);
  });

  it("[P3-06] a shop that allows more gets numbered claims up to its limit", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id, { claimsPerCustomer: 2 });
    const m = await member(shop.id);
    await claim(m, offer, shop.id);
    await claim(m, offer, shop.id);
    expect((await pgError(() => claim(m, offer, shop.id))).constraint_name).toBe(
      "offer_claims_limit",
    );
    const rows = await db().select().from(offerClaims).where(eq(offerClaims.offerId, offer));
    expect(rows.map((r) => r.seq).sort()).toEqual([1, 2]);
  });

  it("[P3-06] the last unit claimed in parallel: exactly one succeeds", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id, { stockLimit: 1 });
    const [a, b] = [await member(shop.id), await member(shop.id)];
    const results = await Promise.all([a, b].map((m) => pgError(() => claim(m, offer, shop.id))));
    expect(results.map((r) => r.constraint_name ?? "ok").sort()).toEqual([
      "offer_claims_stock",
      "ok",
    ]);
    expect(await claimedCount(offer)).toBe(1);
  });

  it("[P3-06] one customer on two devices at once: one claim", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id);
    const m = await member(shop.id);
    const results = await Promise.all([1, 2].map(() => pgError(() => claim(m, offer, shop.id))));
    expect(results.filter((r) => r.code === undefined)).toHaveLength(1);
    expect(await claimedCount(offer)).toBe(1);
  });

  it("[P3-06] never for someone else's membership, another shop's offer, or as a visitor or the team", async () => {
    const [shop, other] = [await makeShop(), await makeShop()];
    const offer = await makeOffer(shop.id);
    const foreign = await makeOffer(other.id);
    const [a, b] = [await member(shop.id), await member(shop.id)];
    const t = await team(shop.id, "owner");
    const tryAs = (scope: Scope, offerId: string, membershipId: string) =>
      pgCode(() => run(scope, claimSql(newId(), offerId, shop.id, membershipId)));
    expect(await tryAs(a.scope, offer, b.membershipId)).toBe(DENIED);
    expect(await tryAs(t.scope, offer, a.membershipId)).toBe(DENIED);
    expect(await tryAs(publicScope("claims RLS test"), offer, a.membershipId)).toBe(DENIED);
    expect(await tryAs(a.scope, foreign, a.membershipId)).toBe(CHECK);
    expect(await claimedCount(offer)).toBe(0);
  });

  it("[P3-06] not after leaving, before the start, after the end, or once ended", async () => {
    const shop = await makeShop();
    const now = Date.now();
    const m = await member(shop.id);
    const future = await makeOffer(shop.id, { startsAt: new Date(now + DAY) });
    const past = await makeOffer(shop.id, {
      startsAt: new Date(now - 3 * DAY),
      endsAt: new Date(now - 1000),
    });
    const ended = await makeOffer(shop.id);
    await db()
      .update(offers)
      .set({ status: "ended", endedAt: new Date() })
      .where(eq(offers.id, ended));
    for (const id of [future, past, ended]) {
      expect((await pgError(() => claim(m, id, shop.id))).constraint_name).toBe(
        "offer_claims_open",
      );
    }
    const open = await makeOffer(shop.id);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, m.membershipId));
    expect(await pgCode(() => claim(m, open, shop.id))).toBe(DENIED);
  });

  it("[P3-06] C-139: every shop state against the plan matrix", async () => {
    for (const [status, allowed] of [
      ["active", true],
      ["expiring", true],
      ["grace", true],
      ["restricted", true],
      ["suspended", false],
      ["closed", false],
    ] as const) {
      const shop = await makeShop();
      const offer = await makeOffer(shop.id);
      const m = await member(shop.id);
      await db().update(shops).set({ status }).where(eq(shops.id, shop.id));
      const got = await pgCode(() => claim(m, offer, shop.id));
      expect(got, status).toBe(allowed ? undefined : CHECK);
    }
  });

  it("[P3-06] an 18+ offer needs the confirmation; a segment offer needs the segment", async () => {
    const shop = await makeShop();
    const adultOnly = await makeOffer(shop.id, { ageRestricted: true });
    const lapsed = await makeOffer(shop.id, { audience: "segment", audienceSegment: "lapsed" });
    const fresh = await makeOffer(shop.id, { audience: "segment", audienceSegment: "new" });
    const [minor, adult] = [await member(shop.id), await member(shop.id, true)];
    expect(await pgCode(() => claim(minor, adultOnly, shop.id))).toBe(DENIED);
    expect(await pgCode(() => claim(adult, adultOnly, shop.id))).toBeUndefined();
    expect(await pgCode(() => claim(minor, lapsed, shop.id))).toBe(DENIED);
    expect(await pgCode(() => claim(minor, fresh, shop.id))).toBeUndefined();
  });

  it("[P3-06] the web role never writes claimed_count, and a customer never confirms or edits a claim", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id);
    const m = await member(shop.id);
    const id = await claim(m, offer, shop.id);
    const owner = await team(shop.id, "owner");
    expect(
      await pgCode(() =>
        run(owner.scope, sql`UPDATE offers SET claimed_count = 0 WHERE id = ${offer}`),
      ),
    ).toBe(DENIED);
    await run(
      m.scope,
      sql`UPDATE offer_claims SET confirmed_at = now(), confirmed_by = ${m.userId} WHERE id = ${id}`,
    );
    const [row] = await db().select().from(offerClaims).where(eq(offerClaims.id, id));
    expect(row?.confirmedAt).toBeNull();
    expect(await pgCode(() => run(m.scope, sql`DELETE FROM offer_claims WHERE id = ${id}`))).toBe(
      DENIED,
    );
  });
});

describe("[P3-06] claim codes: issue and confirm", () => {
  async function claimed(over: Parameters<typeof makeOffer>[1] = {}) {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id, over);
    const m = await member(shop.id);
    const claimId = await claim(m, offer, shop.id);
    const codeId = await code(m, claimId, shop.id);
    return { shop, offer, m, claimId, codeId, staff: await team(shop.id) };
  }

  it("[P3-06] the code lives until the offer ends, whatever the insert says", async () => {
    const w = await claimed();
    const [c] = await db().select().from(redemptionCodes).where(eq(redemptionCodes.id, w.codeId));
    const [o] = await db().select().from(offers).where(eq(offers.id, w.offer));
    expect(c?.expiresAt).toEqual(o?.endsAt);
  });

  it("[P3-06] the team confirms code and claim together, once; no gold moves", async () => {
    const w = await claimed();
    await withScope(w.staff.scope, async (q) => {
      await q.execute(confirmSql(w.codeId, w.staff.userId));
      await q.execute(
        sql`UPDATE offer_claims SET confirmed_at = now(), confirmed_by = ${w.staff.userId} WHERE id = ${w.claimId}`,
      );
    });
    const [row] = await db().select().from(offerClaims).where(eq(offerClaims.id, w.claimId));
    expect(row?.confirmedBy).toBe(w.staff.userId);
    expect(await pgCode(() => code(w.m, w.claimId, w.shop.id))).toBe(DENIED);
  });

  it("[P3-06] a claim can't be marked confirmed without its code's confirm", async () => {
    const w = await claimed();
    expect(
      await pgCode(() =>
        run(
          w.staff.scope,
          sql`UPDATE offer_claims SET confirmed_at = now(), confirmed_by = ${w.staff.userId} WHERE id = ${w.claimId}`,
        ),
      ),
    ).toBe(DENIED);
  });

  it("[P3-06] a confirmed claim code never backs a redeem ledger row (NULL reward)", async () => {
    const w = await claimed();
    expect(
      await pgCode(() =>
        withScope(w.staff.scope, async (q) => {
          await q.execute(confirmSql(w.codeId, w.staff.userId));
          await q.execute(sql`INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, ref, created_by)
            VALUES (${newId()}, ${w.m.membershipId}, ${w.shop.id}, 'redeem', 0, ${`${w.codeId}:redeem`},
                    ${JSON.stringify({ redemptionId: w.codeId })}::jsonb, ${w.staff.userId})`);
        }),
      ),
    ).toBe(DENIED);
  });

  it("[P3-06] refused after the offer ended or was removed, at a suspended shop, and for the team's own claim", async () => {
    const ended = await claimed();
    await db()
      .update(offers)
      .set({ status: "ended", endedAt: new Date() })
      .where(eq(offers.id, ended.offer));
    const removed = await claimed();
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: new Date(), removedReason: "Misleading price" })
      .where(eq(offers.id, removed.offer));
    const suspended = await claimed();
    await db().update(shops).set({ status: "suspended" }).where(eq(shops.id, suspended.shop.id));
    for (const w of [ended, removed, suspended]) {
      expect(await pgCode(() => run(w.staff.scope, confirmSql(w.codeId, w.staff.userId)))).toBe(
        DENIED,
      );
    }
    const own = await claimed();
    await makeStaff(own.shop.id, own.m.userId, "staff");
    const self = mintShopScope({ userId: own.m.userId, shopId: own.shop.id, role: "staff" });
    expect(await pgCode(() => run(self, confirmSql(own.codeId, own.m.userId)))).toBe(DENIED);
  });

  it("[P3-06] an extended offer keeps its codes: they confirm past the old end date", async () => {
    const w = await claimed({ endsAt: new Date(Date.now() + 1500) });
    await db()
      .update(offers)
      .set({ endsAt: new Date(Date.now() + 5 * DAY) })
      .where(eq(offers.id, w.offer));
    await new Promise((r) => setTimeout(r, 1600));
    expect(
      await pgCode(() => run(w.staff.scope, confirmSql(w.codeId, w.staff.userId))),
    ).toBeUndefined();
  });

  it("[P3-06] another shop's team neither sees nor confirms the code or the claim", async () => {
    const w = await claimed();
    const other = await team((await makeShop()).id, "owner");
    await run(other.scope, confirmSql(w.codeId, other.userId));
    const [c] = await db().select().from(redemptionCodes).where(eq(redemptionCodes.id, w.codeId));
    expect(c?.status).toBe("live");
    expect([...(await run(other.scope, sql`SELECT id FROM offer_claims`))]).toEqual([]);
    const [lock] = [
      ...(await run(other.scope, sql`SELECT public.lock_claim_offer(${w.claimId}) AS ok`)),
    ];
    expect(lock?.ok).toBe(false);
  });

  it("[P3-06] one live code per claim, and at most 10 live claim codes per member", async () => {
    const w = await claimed();
    expect(await pgCode(() => code(w.m, w.claimId, w.shop.id))).toBe("23505");
    for (let i = 0; i < 9; i += 1) {
      await code(w.m, await claim(w.m, await makeOffer(w.shop.id), w.shop.id), w.shop.id);
    }
    const eleventh = await claim(w.m, await makeOffer(w.shop.id), w.shop.id);
    expect((await pgError(() => code(w.m, eleventh, w.shop.id))).constraint_name).toBe(
      "redemption_codes_claim_cap",
    );
  });
});

describe("[P3-06] private offers: recipients only", () => {
  async function sent() {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id, { audience: "private" });
    const [to, not] = [await member(shop.id), await member(shop.id)];
    await db()
      .insert(privateOffers)
      .values({ offerId: offer, membershipId: to.membershipId, shopId: shop.id });
    return { shop, offer, to, not, owner: await team(shop.id, "owner") };
  }
  const reads = async (scope: Scope, offer: string) =>
    [...(await run(scope, sql`SELECT id FROM offers WHERE id = ${offer}`))].length === 1;
  const decide = (scope: Scope, offer: string, status: string) =>
    run(
      scope,
      sql`UPDATE private_offers SET status = ${status}, decided_at = now() WHERE offer_id = ${offer}`,
    );

  it("[P3-06] only the recipient reads the offer; the shop never reads who received it", async () => {
    const w = await sent();
    expect(await reads(w.to.scope, w.offer)).toBe(true);
    expect(await reads(w.not.scope, w.offer)).toBe(false);
    expect(await reads(publicScope("private offers RLS test"), w.offer)).toBe(false);
    expect([...(await run(w.owner.scope, sql`SELECT offer_id FROM private_offers`))]).toEqual([]);
    expect([...(await run(w.not.scope, sql`SELECT offer_id FROM private_offers`))]).toEqual([]);
  });

  it("[P3-06] a claim needs Accept first; Skip is final", async () => {
    const w = await sent();
    expect(await pgCode(() => claim(w.to, w.offer, w.shop.id))).toBe(DENIED);
    await decide(w.to.scope, w.offer, "accepted");
    expect(await pgCode(() => claim(w.to, w.offer, w.shop.id))).toBeUndefined();
    const s = await sent();
    await decide(s.to.scope, s.offer, "skipped");
    expect(await pgCode(() => decide(s.to.scope, s.offer, "accepted"))).toBe(DENIED);
    expect(await pgCode(() => claim(s.to, s.offer, s.shop.id))).toBe(DENIED);
  });

  it("[P3-06] the shop adds no recipients; a target names its own private offer and member", async () => {
    const w = await sent();
    const other = await makeShop();
    const stranger = await member(other.id);
    expect(
      await pgCode(() =>
        run(
          w.owner.scope,
          sql`INSERT INTO private_offers (offer_id, membership_id, shop_id) VALUES (${w.offer}, ${w.not.membershipId}, ${w.shop.id})`,
        ),
      ),
    ).toBe(DENIED);
    const target = (scope: Scope, offer: string, shopId: string, membershipId: string) =>
      pgCode(() =>
        run(
          scope,
          sql`INSERT INTO private_offer_targets (offer_id, shop_id, membership_id) VALUES (${offer}, ${shopId}, ${membershipId})`,
        ),
      );
    const open = await makeOffer(w.shop.id);
    const staff = await team(w.shop.id);
    expect(await target(w.owner.scope, w.offer, w.shop.id, stranger.membershipId)).toBe(DENIED);
    expect(await target(w.owner.scope, open, w.shop.id, w.to.membershipId)).toBe(DENIED);
    expect(await target(staff.scope, w.offer, w.shop.id, w.to.membershipId)).toBe(DENIED);
    expect(await target(w.owner.scope, w.offer, w.shop.id, w.to.membershipId)).toBeUndefined();
  });

  it("[P3-06] a private offer needs no banner, and is never a Daily Drop", async () => {
    const shop = await makeShop();
    const base = {
      shopId: shop.id,
      status: "live" as const,
      title: "For you",
      description: "A thank you.",
      startsAt: new Date(Date.now() - 1000),
      endsAt: new Date(Date.now() + DAY),
    };
    await db()
      .insert(offers)
      .values({ ...base, kind: "shop", audience: "private" });
    expect(
      await pgCode(() =>
        db()
          .insert(offers)
          .values({ ...base, kind: "shop", audience: "members" }),
      ),
    ).toBe(CHECK);
    expect(
      await pgCode(() =>
        db()
          .insert(offers)
          .values({ ...base, kind: "daily_drop", audience: "private" }),
      ),
    ).toBe(CHECK);
  });
});

describe("[P3-06] admin removal", () => {
  async function admin(role: "owner" | "support" | "moderator" | "finance") {
    const u = await makeUser();
    await db().insert(adminMembers).values({ userId: u.id, role });
    return mintAdminScope({ userId: u.id, role });
  }
  const removal = (offer: string, reason: string) =>
    sql`UPDATE offers SET status = 'removed', removed_at = now(), removed_reason = ${reason} WHERE id = ${offer}`;
  const status = async (offer: string) =>
    (await db().select({ s: offers.status }).from(offers).where(eq(offers.id, offer)))[0]?.s;

  it("[P3-06] owner and moderator remove with a reason; support, finance and the shop can't", async () => {
    const shop = await makeShop();
    for (const role of ["owner", "moderator"] as const) {
      const offer = await makeOffer(shop.id);
      await run(await admin(role), removal(offer, "Misleading price"));
      expect(await status(offer), role).toBe("removed");
    }
    const offer = await makeOffer(shop.id);
    for (const role of ["support", "finance"] as const) {
      await run(await admin(role), removal(offer, "Misleading price"));
      expect(await status(offer), role).toBe("live");
    }
    const owner = await team(shop.id, "owner");
    expect(await pgCode(() => run(owner.scope, removal(offer, "Misleading price")))).toBe(DENIED);
  });

  it("[P3-06] a removal needs a real reason and changes nothing else", async () => {
    const shop = await makeShop();
    const offer = await makeOffer(shop.id);
    const mod = await admin("moderator");
    expect(await pgCode(() => run(mod, removal(offer, "short")))).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(
          mod,
          sql`UPDATE offers SET status = 'removed', removed_at = now(), removed_reason = 'Misleading price', title = 'x' WHERE id = ${offer}`,
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() => run(mod, sql`UPDATE offers SET title = 'x' WHERE id = ${offer}`)),
    ).toBe(DENIED);
    expect(await status(offer)).toBe("live");
  });

  it("[P3-13] admin owners and moderators read published offers but never a shop's drafts", async () => {
    const shop = await makeShop();
    for (const role of ["owner", "moderator"] as const) {
      const draft = await makeOffer(shop.id, { status: "draft", startsAt: null, endsAt: null });
      const live = await makeOffer(shop.id);
      const ended = await makeOffer(shop.id);
      await db()
        .update(offers)
        .set({ status: "ended", endedAt: new Date() })
        .where(eq(offers.id, ended));
      const scope = await admin(role);
      const seen = await run(
        scope,
        sql`SELECT id FROM offers WHERE id IN (${draft}, ${live}, ${ended}) ORDER BY id`,
      );
      expect(
        [...seen].map((r) => r.id),
        role,
      ).toEqual([live, ended].sort());
      // The removal still reads its own row back (UPDATE … RETURNING passes the read policy).
      const back = await run(
        scope,
        sql`UPDATE offers SET status = 'removed', removed_at = now(), removed_reason = 'Misleading price'
             WHERE id = ${live} RETURNING id`,
      );
      expect(
        [...back].map((r) => r.id),
        role,
      ).toEqual([live]);
    }
  });
});
