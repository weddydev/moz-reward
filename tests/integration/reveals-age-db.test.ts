import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  ageRefusals,
  customerProfiles,
  listingReveals,
  listings,
  userBlocks,
  users,
} from "@/server/db/schema";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-03] step B (plan docs/phases/P4-03-plan.md §2, §9 MUST 1/3/4/6/8, SHOULD 2/5; migration 0126): the database's
 * own walls for the number reveal (`listing_reveal`, owner moz_reveal), the hide toggle (`listings_guard`) and the
 * 18+ confirmation (`customer_confirm_adult`, owner moz_age; `age_refusals`). Raw SQL as the web role (moz_app)
 * under each scope; no service rule helps here. Rows the web role can't write are seeded by the owner role.
 */

const DENIED = "42501";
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
const rows = async <T>(scope: Scope, q: SQL): Promise<T[]> =>
  (await withScope(scope, (tx) => tx.execute(q))) as unknown as T[];

type Customer = { id: string; scope: Scope };

async function customer(o: { adult?: boolean } = {}): Promise<Customer> {
  const adult = o.adult ?? true;
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

/** A listing written by the owner role (no guard), with a stand-in sealed number unless `phone: false`. */
async function listing(
  sellerId: string,
  o: {
    status?: "active" | "pending_review" | "sold" | "ended" | "removed";
    expiresAt?: Date;
    hidden?: boolean;
    phone?: boolean;
  } = {},
): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  const phone = o.phone ?? true;
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: "Road bike",
      description: "Steel frame, 56 cm.",
      pricePence: 12000,
      category: "sports",
      areaLabel: "Leeds",
      sellerType: "private",
      contactPhoneEnc: phone ? `sealed-${id}` : null,
      contactPhoneKeyId: phone ? "k1" : null,
      contactPhoneHidden: o.hidden ?? false,
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : new Date(),
    });
  return id;
}

type Reveal = { outcome: string; phone_enc: string | null; phone_key_id: string | null };

async function reveal(scope: Scope, listingId: string, revealId: string = newId()) {
  const [r] = await rows<Reveal>(
    scope,
    sql`SELECT outcome, phone_enc, phone_key_id FROM listing_reveal(${listingId}::uuid, ${revealId}::uuid)`,
  );
  return r;
}

const revealRows = (viewerId: string) =>
  db().select().from(listingReveals).where(eq(listingReveals.viewerId, viewerId));

/** Today's London date as the database sees it (the definer's `reveal_day`). */
async function londonToday(): Promise<string> {
  const [r] = (await db().execute(
    sql`SELECT ((now() AT TIME ZONE 'Europe/London')::date)::text AS d`,
  )) as unknown as { d: string }[];
  return r!.d;
}

async function adminScope(role: AdminScope["role"]): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

async function staffScope(): Promise<Scope> {
  const shop = await makeShop({ status: "active" });
  const u = await makeUser();
  await makeStaff(shop.id, u.id, "owner");
  return mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
}

describe("[P4-03] listing_reveal (definer): the reveal's walls and its log", () => {
  it("an adult buyer gets the sealed number and one log row; a same-day repeat is free and writes no second row", async () => {
    const s = await customer();
    const b = await customer();
    const id = await listing(s.id);
    expect(await reveal(b.scope, id)).toEqual({
      outcome: "ok",
      phone_enc: `sealed-${id}`,
      phone_key_id: "k1",
    });
    expect(await reveal(b.scope, id)).toMatchObject({ outcome: "ok", phone_enc: `sealed-${id}` });
    const logged = await revealRows(b.id);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      listingId: id,
      viewerId: b.id,
      sellerId: s.id,
      revealDay: await londonToday(),
    });
  });

  it("a double tap (two at once) writes one row", async () => {
    const s = await customer();
    const b = await customer();
    const id = await listing(s.id);
    const both = await Promise.all([reveal(b.scope, id), reveal(b.scope, id)]);
    expect(both.map((r) => r?.outcome)).toEqual(["ok", "ok"]);
    expect(await revealRows(b.id)).toHaveLength(1);
  });

  it("only a customer scope may call it: shop staff, admins and visitors are refused (42501)", async () => {
    const s = await customer();
    const id = await listing(s.id);
    for (const scope of [
      await staffScope(),
      await adminScope("owner"),
      await adminScope("support"),
      publicScope("test: reveal as a visitor"),
    ])
      expect(await pgCode(() => reveal(scope, id)), scope.kind).toBe(DENIED);
  });

  it("the buyer: adult_required without the 18+ flag; forbidden when blocked, erased or with no profile; none logged", async () => {
    const s = await customer();
    const id = await listing(s.id);
    const minor = await customer({ adult: false });
    expect(await reveal(minor.scope, id)).toEqual({
      outcome: "adult_required",
      phone_enc: null,
      phone_key_id: null,
    });
    const blocked = await customer();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    const erased = await customer();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));
    const bare = await makeUser({ password: null });
    const noProfile = { id: bare.id, scope: mintCustomerScope({ userId: bare.id }) };
    for (const c of [blocked, erased, noProfile])
      expect(await reveal(c.scope, id)).toEqual({
        outcome: "forbidden",
        phone_enc: null,
        phone_key_id: null,
      });
    for (const c of [minor, blocked, erased, noProfile]) expect(await revealRows(c.id)).toEqual([]);
  });

  it("the seller's own listing → own; a missing one → not_found; neither logged", async () => {
    const s = await customer();
    const id = await listing(s.id);
    expect((await reveal(s.scope, id))?.outcome).toBe("own");
    expect((await reveal(s.scope, newId()))?.outcome).toBe("not_found");
    expect(await revealRows(s.id)).toEqual([]);
  });

  it("not live: pending or removed → not_found; sold, ended or expired → ended; never a number, never logged", async () => {
    const s = await customer();
    const b = await customer();
    const cases = [
      [await listing(s.id, { status: "pending_review" }), "not_found"],
      [await listing(s.id, { status: "removed" }), "not_found"],
      [await listing(s.id, { status: "sold" }), "ended"],
      [await listing(s.id, { status: "ended" }), "ended"],
      [await listing(s.id, { expiresAt: new Date(Date.now() - 60_000) }), "ended"],
    ] as const;
    for (const [id, outcome] of cases)
      expect(await reveal(b.scope, id), outcome).toEqual({
        outcome,
        phone_enc: null,
        phone_key_id: null,
      });
    expect(await revealRows(b.id)).toEqual([]);
  });

  it("a seller admin-blocked or erased → not_found; a block either way → not_found; none logged", async () => {
    const b = await customer();
    const blockedSeller = await customer();
    const erasedSeller = await customer();
    const one = await listing(blockedSeller.id);
    const two = await listing(erasedSeller.id);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blockedSeller.id));
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erasedSeller.id));
    expect((await reveal(b.scope, one))?.outcome).toBe("not_found");
    expect((await reveal(b.scope, two))?.outcome).toBe("not_found");

    const s1 = await customer();
    const s2 = await customer();
    const l1 = await listing(s1.id);
    const l2 = await listing(s2.id);
    await db().insert(userBlocks).values({ blockerId: b.id, blockedId: s1.id }); // the buyer blocked the seller
    await db().insert(userBlocks).values({ blockerId: s2.id, blockedId: b.id }); // the seller blocked the buyer
    expect((await reveal(b.scope, l1))?.outcome).toBe("not_found");
    expect((await reveal(b.scope, l2))?.outcome).toBe("not_found");
    expect(await revealRows(b.id)).toEqual([]);
  });

  it("a hidden number (or none) → hidden, not logged; hiding after a reveal applies to the next one at once", async () => {
    const s = await customer();
    const b = await customer();
    const hidden = await listing(s.id, { hidden: true });
    const none = await listing(s.id, { phone: false });
    expect((await reveal(b.scope, hidden))?.outcome).toBe("hidden");
    expect((await reveal(b.scope, none))?.outcome).toBe("hidden");
    expect(await revealRows(b.id)).toEqual([]);

    const shown = await listing(s.id);
    expect((await reveal(b.scope, shown))?.outcome).toBe("ok");
    await run(
      s.scope,
      sql`UPDATE listings SET contact_phone_hidden = true WHERE id = ${shown}::uuid`,
    );
    expect(await reveal(b.scope, shown)).toEqual({
      outcome: "hidden",
      phone_enc: null,
      phone_key_id: null,
    });
    expect(await revealRows(b.id)).toHaveLength(1);
  });

  it("20 distinct listings a London day: the 21st → limit (not logged); yesterday's don't count; a repeat at 20 stays free", async () => {
    const s = await customer();
    const b = await customer();
    const today = await londonToday();
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - DAY).toISOString().slice(0, 10);
    // 5 of yesterday (London) and 19 of today, as the definer would have written them.
    const seed = (day: string) => ({
      id: newId(),
      listingId: newId(),
      viewerId: b.id,
      sellerId: s.id,
      revealDay: day,
    });
    await db()
      .insert(listingReveals)
      .values([
        ...Array.from({ length: 5 }, () => seed(yesterday)),
        ...Array.from({ length: 19 }, () => seed(today)),
      ]);
    const twentieth = await listing(s.id);
    const twentyFirst = await listing(s.id);
    expect((await reveal(b.scope, twentieth))?.outcome).toBe("ok");
    expect(await reveal(b.scope, twentyFirst)).toEqual({
      outcome: "limit",
      phone_enc: null,
      phone_key_id: null,
    });
    expect((await reveal(b.scope, twentieth))?.outcome).toBe("ok");
    expect(await revealRows(b.id)).toHaveLength(25);
  });

  it("25 parallel reveals of different listings with room for 3 → exactly 3 numbers", async () => {
    const s = await customer();
    const b = await customer();
    const today = await londonToday();
    await db()
      .insert(listingReveals)
      .values(
        Array.from({ length: 17 }, () => ({
          id: newId(),
          listingId: newId(),
          viewerId: b.id,
          sellerId: s.id,
          revealDay: today,
        })),
      );
    const ids = await Promise.all(Array.from({ length: 25 }, () => listing(s.id)));
    const results = await Promise.all(ids.map((id) => reveal(b.scope, id)));
    const ok = results.filter((r) => r?.outcome === "ok");
    expect(ok).toHaveLength(3);
    expect(ok.every((r) => r?.phone_enc?.startsWith("sealed-"))).toBe(true);
    expect(results.filter((r) => r?.outcome === "limit")).toHaveLength(22);
    expect(await revealRows(b.id)).toHaveLength(20);
  }, 60_000);

  it("needs READ COMMITTED, and refuses a null argument", async () => {
    const s = await customer();
    const b = await customer();
    const id = await listing(s.id);
    expect(
      await pgCode(() =>
        dbAs("app").transaction(
          async (tx) => {
            await tx.execute(
              sql`SELECT set_config('app.scope', 'customer', true), set_config('app.user_id', ${b.id}, true)`,
            );
            return tx.execute(sql`SELECT * FROM listing_reveal(${id}::uuid, ${newId()}::uuid)`);
          },
          { isolationLevel: "repeatable read" },
        ),
      ),
    ).toBe("25000");
    expect(
      await pgCode(() => run(b.scope, sql`SELECT * FROM listing_reveal(NULL, ${newId()}::uuid)`)),
    ).toBe("22023");
  });
});

describe("[P4-03] listing_reveals: who may read and write the log (§9 MUST 3/4)", () => {
  it("the web role neither reads nor writes it, under any scope (the seller never sees who revealed)", async () => {
    const s = await customer();
    const b = await customer();
    const id = await listing(s.id);
    expect((await reveal(b.scope, id))?.outcome).toBe("ok");
    for (const scope of [s.scope, b.scope, await adminScope("owner")])
      expect(
        await pgCode(() => run(scope, sql`SELECT viewer_id FROM listing_reveals`)),
        scope.kind,
      ).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(
          b.scope,
          sql`INSERT INTO listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day)
              VALUES (${newId()}, ${id}, ${b.id}, ${s.id}, current_date)`,
        ),
      ),
    ).toBe(DENIED);
  });

  it("holds ids, the day and the time only; a buyer can't log their own listing", async () => {
    const cols = (await db().execute(sql`
      SELECT column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'listing_reveals' ORDER BY column_name`)) as unknown as {
      c: string;
    }[];
    expect(cols.map((r) => r.c)).toEqual([
      "created_at",
      "id",
      "listing_id",
      "reveal_day",
      "seller_id",
      "viewer_id",
    ]);
    const u = await makeUser({ password: null });
    const e = await pgError(() =>
      db().insert(listingReveals).values({
        id: newId(),
        listingId: newId(),
        viewerId: u.id,
        sellerId: u.id,
        revealDay: "2026-12-10",
      }),
    );
    expect(e.constraint_name).toBe("listing_reveals_not_own");
  });

  it("the definers' owners can't log in, and no login role is a member of them", async () => {
    const roles = (await db().execute(sql`
      SELECT r.rolname AS name, r.rolcanlogin AS login,
             pg_has_role('moz_app', r.oid, 'MEMBER') AS app,
             pg_has_role('moz_worker', r.oid, 'MEMBER') AS worker,
             pg_has_role('moz_auth', r.oid, 'MEMBER') AS auth
        FROM pg_roles r WHERE r.rolname IN ('moz_reveal', 'moz_age') ORDER BY 1`)) as unknown as {
      name: string;
      login: boolean;
      app: boolean;
      worker: boolean;
      auth: boolean;
    }[];
    expect(roles).toEqual([
      { name: "moz_age", login: false, app: false, worker: false, auth: false },
      { name: "moz_reveal", login: false, app: false, worker: false, auth: false },
    ]);
    const exec = (await db().execute(sql`
      SELECT p.proname AS name, has_function_privilege('moz_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('moz_worker', p.oid, 'EXECUTE') AS worker,
             has_function_privilege('moz_auth', p.oid, 'EXECUTE') AS auth
        FROM pg_proc p WHERE p.proname IN ('listing_reveal', 'customer_confirm_adult') ORDER BY 1`)) as unknown as {
      name: string;
      app: boolean;
      worker: boolean;
      auth: boolean;
    }[];
    expect(exec).toEqual([
      { name: "customer_confirm_adult", app: true, worker: false, auth: false },
      { name: "listing_reveal", app: true, worker: false, auth: false },
    ]);
  });
});

describe("[P4-03] listings: the seller hides or shows their number (listings_guard, plan D8)", () => {
  it("toggles on an open listing without the version rule; nothing else in the same update; never on a closed one", async () => {
    const s = await customer();
    const id = await listing(s.id);
    const pending = await listing(s.id, { status: "pending_review" });
    const sold = await listing(s.id, { status: "sold" });
    const version = async (lid: string) =>
      (await db().select().from(listings).where(eq(listings.id, lid)))[0];

    for (const lid of [id, pending]) {
      await run(s.scope, sql`UPDATE listings SET contact_phone_hidden = true WHERE id = ${lid}`);
      expect(await version(lid)).toMatchObject({ contactPhoneHidden: true, version: 1 });
    }
    await run(s.scope, sql`UPDATE listings SET contact_phone_hidden = false WHERE id = ${id}`);
    expect(await version(id)).toMatchObject({ contactPhoneHidden: false, version: 1 });

    // With anything else (even a version bump) in the same update → refused.
    for (const set of [
      sql`contact_phone_hidden = true, title = 'Changed'`,
      sql`contact_phone_hidden = true, version = version + 1`,
    ])
      expect(
        await pgCode(() => run(s.scope, sql`UPDATE listings SET ${set} WHERE id = ${id}`)),
      ).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(s.scope, sql`UPDATE listings SET contact_phone_hidden = true WHERE id = ${sold}`),
      ),
    ).toBe(DENIED);
    // A content edit still needs version + 1 and leaves the hidden flag alone.
    await run(
      s.scope,
      sql`UPDATE listings SET title = 'Edited', version = version + 1 WHERE id = ${id}`,
    );
    expect(await version(id)).toMatchObject({
      title: "Edited",
      version: 2,
      contactPhoneHidden: false,
    });
  });

  it("another customer can't hide someone else's number (no row changes); the column is readable by the web role", async () => {
    const s = await customer();
    const other = await customer();
    const id = await listing(s.id);
    await run(other.scope, sql`UPDATE listings SET contact_phone_hidden = true WHERE id = ${id}`);
    const [row] = await db().select().from(listings).where(eq(listings.id, id));
    expect(row?.contactPhoneHidden).toBe(false);
    expect(
      await rows<{ h: boolean }>(
        other.scope,
        sql`SELECT contact_phone_hidden AS h FROM listings WHERE id = ${id}`,
      ),
    ).toEqual([{ h: false }]);
    expect(
      await pgCode(() =>
        run(other.scope, sql`SELECT contact_phone_enc FROM listings WHERE id = ${id}`),
      ),
    ).toBe(DENIED);
  });
});

/** This London month (year, month): the rule's "today". */
function londonMonth(): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date());
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: n("year"), month: n("month") };
}

/** The month `back` years and `plus` months from this London month. */
function monthFrom(back: number, plus = 0): { year: number; month: number } {
  const now = londonMonth();
  const total = (now.year - back) * 12 + (now.month - 1) + plus;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
}

async function confirm(scope: Scope, at: { year: number | null; month: number | null }) {
  const [r] = await rows<{ outcome: string }>(
    scope,
    sql`SELECT customer_confirm_adult(${at.year}::int, ${at.month}::int) AS outcome`,
  );
  return r?.outcome;
}

const profile = async (id: string) =>
  (await db().select().from(customerProfiles).where(eq(customerProfiles.userId, id)))[0];
const refusal = async (id: string) =>
  (await db().select().from(ageRefusals).where(eq(ageRefusals.userId, id)))[0];

describe("[P4-03] customer_confirm_adult (definer) and age_refusals", () => {
  it("born in this London month 18 years ago passes; the month after is under 18 (month granularity)", async () => {
    const adult = await customer({ adult: false });
    const before = Date.now();
    expect(await confirm(adult.scope, monthFrom(18))).toBe("confirmed");
    const p = await profile(adult.id);
    expect(p?.isAdultConfirmed).toBe(true);
    expect(p?.adultConfirmedAt?.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(await refusal(adult.id)).toBeUndefined();
    expect(await confirm(adult.scope, monthFrom(18))).toBe("already");

    const young = await customer({ adult: false });
    expect(await confirm(young.scope, monthFrom(18, 1))).toBe("under_18");
    expect(await profile(young.id)).toMatchObject({
      isAdultConfirmed: false,
      adultConfirmedAt: null,
    });
    expect((await refusal(young.id))?.refusedAt).toBeInstanceOf(Date);
  });

  it("an under-18 answer locks the check for 12 months, whatever is sent next; an older one unlocks it", async () => {
    const c = await customer({ adult: false });
    expect(await confirm(c.scope, monthFrom(17))).toBe("under_18");
    expect(await confirm(c.scope, monthFrom(40))).toBe("locked");
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);

    await db()
      .update(ageRefusals)
      .set({ refusedAt: new Date(Date.now() - 366 * DAY) })
      .where(eq(ageRefusals.userId, c.id));
    expect(await confirm(c.scope, monthFrom(40))).toBe("confirmed");
    expect(await refusal(c.id)).toBeUndefined();
  });

  it("under 13 → under_13 with the same refusal record and nothing more", async () => {
    const c = await customer({ adult: false });
    expect(await confirm(c.scope, monthFrom(12))).toBe("under_13");
    expect(await refusal(c.id)).toBeDefined();
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
    expect(await confirm(c.scope, monthFrom(30))).toBe("locked");
  });

  it("invalid answers store nothing: month 0 or 13, a future month, over 120 years ago, missing values", async () => {
    const c = await customer({ adult: false });
    for (const at of [
      { year: 1990, month: 0 },
      { year: 1990, month: 13 },
      monthFrom(0, 1),
      monthFrom(121),
      { year: 1990, month: null },
      { year: null, month: 5 },
      { year: 2_000_000_000, month: 1 },
    ])
      expect(await confirm(c.scope, at), JSON.stringify(at)).toBe("invalid");
    expect(await refusal(c.id)).toBeUndefined();
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
    // 120 years ago this month is still a valid (adult) answer.
    expect(await confirm(c.scope, monthFrom(120))).toBe("confirmed");
  });

  it("only a customer scope may call it (42501); a blocked, erased or profile-less account → forbidden", async () => {
    for (const scope of [
      await staffScope(),
      await adminScope("owner"),
      await adminScope("support"),
      publicScope("test: confirm age as a visitor"),
    ])
      expect(await pgCode(() => confirm(scope, monthFrom(30))), scope.kind).toBe(DENIED);
    const blocked = await customer({ adult: false });
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    const erased = await customer({ adult: false });
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, erased.id));
    const bare = await makeUser({ password: null });
    for (const scope of [blocked.scope, erased.scope, mintCustomerScope({ userId: bare.id })])
      expect(await confirm(scope, monthFrom(30))).toBe("forbidden");
    expect((await profile(blocked.id))?.isAdultConfirmed).toBe(false);
  });

  it("the web role can't set the flag itself, nor write a refusal", async () => {
    const c = await customer({ adult: false });
    expect(
      await pgCode(() =>
        run(
          c.scope,
          sql`UPDATE customer_profiles SET is_adult_confirmed = true, adult_confirmed_at = now() WHERE user_id = ${c.id}`,
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() => run(c.scope, sql`INSERT INTO age_refusals (user_id) VALUES (${c.id})`)),
    ).toBe(DENIED);
  });

  it("RLS on age_refusals: the customer reads their own; admin Owner and Support read and clear; nobody else", async () => {
    const a = await customer({ adult: false });
    const b = await customer({ adult: false });
    expect(await confirm(a.scope, monthFrom(16))).toBe("under_18");
    expect(await confirm(b.scope, monthFrom(16))).toBe("under_18");
    const visible = async (scope: Scope) =>
      (await rows<{ u: string }>(scope, sql`SELECT user_id AS u FROM age_refusals`))
        .map((r) => r.u)
        .filter((u) => u === a.id || u === b.id)
        .sort();
    expect(await visible(a.scope)).toEqual([a.id]);
    const both = [a.id, b.id].sort();
    const owner = await adminScope("owner");
    const support = await adminScope("support");
    expect(await visible(owner)).toEqual(both);
    expect(await visible(support)).toEqual(both);
    for (const scope of [
      await adminScope("moderator"),
      await adminScope("finance"),
      await staffScope(),
    ])
      expect(await visible(scope), scope.kind).toEqual([]);

    // Deletes: the customer, a moderator and staff remove nothing; support clears one.
    const del = (scope: Scope, id: string) =>
      run(scope, sql`DELETE FROM age_refusals WHERE user_id = ${id}`);
    await del(a.scope, a.id);
    await del(await adminScope("moderator"), a.id);
    await del(await staffScope(), a.id);
    expect(await refusal(a.id)).toBeDefined();
    await del(support, a.id);
    expect(await refusal(a.id)).toBeUndefined();
    expect(await refusal(b.id)).toBeDefined();
    // Clearing never sets the flag: the customer answers again.
    expect((await profile(a.id))?.isAdultConfirmed).toBe(false);
    expect(
      await pgCode(() =>
        run(owner, sql`UPDATE age_refusals SET refused_at = now() WHERE user_id = ${b.id}`),
      ),
    ).toBe(DENIED);
  });

  it("the worker deletes a refusal only 12 months after it was given", async () => {
    const c = await customer({ adult: false });
    expect(await confirm(c.scope, monthFrom(16))).toBe("under_18");
    expect(
      await pgCode(() =>
        dbAs("system").execute(sql`DELETE FROM age_refusals WHERE user_id = ${c.id}::uuid`),
      ),
    ).toBe(DENIED);
    await db()
      .update(ageRefusals)
      .set({ refusedAt: new Date(Date.now() - 366 * DAY) })
      .where(eq(ageRefusals.userId, c.id));
    await dbAs("system").execute(sql`DELETE FROM age_refusals WHERE user_id = ${c.id}::uuid`);
    expect(await refusal(c.id)).toBeUndefined();
  });

  it("the export shows only the answer's date; erasure deletes the refusal and clears the flag", async () => {
    const c = await customer({ adult: false });
    expect(await confirm(c.scope, monthFrom(16))).toBe("under_18");
    const at = monthFrom(16);
    const data = await readDsarData(systemScope("test: age export"), c.id, () => "unused");
    expect(data.age_check).toEqual([
      { answer: "You told us you were under 18", answered_at: expect.any(String) as unknown },
    ]);
    expect(JSON.stringify(data)).not.toContain(`${String(at.year)}-`);

    const support = await adminScope("support");
    const opened = await openCustomerDataRequest(support, {
      userId: c.id,
      kind: "deletion",
      ip: "203.0.113.42",
    });
    const result = await runCustomerEraseJob(
      { requestId: opened.request.id },
      await adminScope("owner"),
    );
    expect(result).toMatchObject({ erased: true });
    expect(await refusal(c.id)).toBeUndefined();

    const adult = await customer();
    const opened2 = await openCustomerDataRequest(support, {
      userId: adult.id,
      kind: "deletion",
      ip: "203.0.113.42",
    });
    await runCustomerEraseJob({ requestId: opened2.request.id }, await adminScope("owner"));
    expect(await profile(adult.id)).toMatchObject({
      isAdultConfirmed: false,
      adultConfirmedAt: null,
    });
  }, 60_000);

  it("no column anywhere in public holds a date or year of birth (COMPLIANCE §7: birth month and year never stored)", async () => {
    const cols = (await db().execute(sql`
      SELECT table_name || '.' || column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public'
         AND column_name ~* '(birth_?(year|month|date)|date_of_birth|^dob$|_dob$|year_of_birth|month_of_birth)'`)) as unknown as {
      c: string;
    }[];
    expect(cols.map((r) => r.c)).toEqual([]);
  });
});
