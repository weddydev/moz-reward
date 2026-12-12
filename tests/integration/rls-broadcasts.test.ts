import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  mintViewAsScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { withScope } from "@/server/repos/_base";
import {
  makeAdmin,
  makeCustomerProfile,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-09] step D (plan docs/plans/p4-09.md §3, §10 MUST 5, MUST 7, SHOULD 9, SHOULD 12; migration 0132): the
 * database's own walls for platform broadcasts. Raw SQL under each scope: the plain-text CHECKs, the admin owner's
 * insert and cancel, broadcasts_status_guard per role and transition (by clock_timestamp()), the shop-scope reads
 * through app_read_shop_id() (team and view-as; cross-shop), broadcast_shops, listing_category_in_use and the
 * retention guard. Rows the web role can't write (past send times, sent rows) are seeded by the owner role.
 */

const DENIED = "42501";
const CHECK = "23514";
const INVALID = "22023";
const NOT_READY = "55000";
const WORKER = systemScope("test: broadcasts send job");

type PgError = { code?: string };
async function pgCode(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    const e = err as PgError & { cause?: PgError };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

const run = (scope: Scope, q: SQL) => withScope(scope, (tx) => tx.execute(q));
const rows = async <T>(scope: Scope, q: SQL): Promise<T[]> =>
  (await withScope(scope, (tx) => tx.execute(q))) as unknown as T[];

async function admin(role: "owner" | "support" | "moderator" | "finance" = "owner") {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return { id: u.id, scope: mintAdminScope({ userId: u.id, role }) };
}

async function shopWithOwner() {
  const [shop, owner] = await Promise.all([makeShop({ status: "active" }), makeUser()]);
  await makeStaff(shop.id, owner.id, "owner");
  return { shop, scope: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }) };
}

/** A broadcast seeded by the owner role (bypasses the guard), times relative to now() as SQL intervals. */
async function seed(o: {
  status?: "scheduled" | "sending" | "sent" | "cancelled";
  sendAt?: string;
  showUntil?: string;
  createdBy?: string | null;
}): Promise<string> {
  const id = newId();
  const status = o.status ?? "scheduled";
  const sendAt = sql.raw(`now() + interval '${o.sendAt ?? "1 hour"}'`);
  const showUntil = sql.raw(`now() + interval '${o.showUntil ?? "7 days"}'`);
  await db().execute(sql`
    INSERT INTO broadcasts (id, title, body, send_at, show_until, status, created_by, sent_at, cancelled_at)
    VALUES (${id}::uuid, 'Maintenance tonight', 'The app may be slow from 10pm.', ${sendAt}, ${showUntil},
            ${status}, ${o.createdBy ?? null}::uuid,
            ${status === "sent" ? sql`now()` : sql`NULL`}, ${status === "cancelled" ? sql`now()` : sql`NULL`})`);
  return id;
}

const deliver = (broadcastId: string, shopId: string) =>
  db().execute(
    sql`INSERT INTO broadcast_shops (broadcast_id, shop_id) VALUES (${broadcastId}::uuid, ${shopId}::uuid)`,
  );

const statusOf = async (id: string) =>
  (
    (await db().execute(
      sql`SELECT status, cancelled_at, sent_at, send_cursor, shops_reached FROM broadcasts WHERE id = ${id}::uuid`,
    )) as unknown as {
      status: string;
      cancelled_at: Date | null;
      sent_at: Date | null;
      send_cursor: string | null;
      shops_reached: number;
    }[]
  )[0];

const insertAs = (scope: Scope, by: string, title: string, body: string, status = "scheduled") =>
  run(
    scope,
    sql`INSERT INTO broadcasts (id, title, body, send_at, show_until, status, created_by)
        VALUES (${newId()}::uuid, ${title}, ${body}, now() + interval '1 hour', now() + interval '2 days',
                ${status}, ${by}::uuid)`,
  );

describe("[P4-09] broadcasts: plain text at the database (MUST 7)", () => {
  it("[P4-09] a raw insert with a bidi override, a control character or a link is refused by CHECK", async () => {
    const a = await admin();
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello \u202Eevil", "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello", "Body \u2066x\u2069"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello\u200F", "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Bell\u0007", "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Two\nlines", "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello", "See https://x.example"))).toBe(
      CHECK,
    );
    expect(await pgCode(() => insertAs(a.scope, a.id, "Visit WWW.example", "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello", "Tab\there"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "x".repeat(61), "Body"))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "Hello", "y".repeat(301)))).toBe(CHECK);
    expect(await pgCode(() => insertAs(a.scope, a.id, "   ", "Body"))).toBe(CHECK);
    // A body keeps its line breaks; plain sentences, prices and times pass.
    expect(
      await pgCode(() =>
        insertAs(a.scope, a.id, "New look from 5pm", "Line one.\nLine two, e.g. £5 off."),
      ),
    ).toBeUndefined();
  });

  it("[P4-09] the banner window is after the send and at most 14 days", async () => {
    const a = await admin();
    const at = (send: string, until: string) =>
      run(
        a.scope,
        sql`INSERT INTO broadcasts (id, title, body, send_at, show_until, status, created_by)
            VALUES (${newId()}::uuid, 'Hello', 'Body', ${sql.raw(send)}, ${sql.raw(until)}, 'scheduled',
                    ${a.id}::uuid)`,
      );
    expect(await pgCode(() => at("now() + interval '1 hour'", "now() + interval '1 hour'"))).toBe(
      CHECK,
    );
    expect(await pgCode(() => at("now() + interval '1 hour'", "now() + interval '15 days'"))).toBe(
      CHECK,
    );
    expect(await pgCode(() => at("now()", "now() + interval '14 days'"))).toBeUndefined();
  });
});

describe("[P4-09] broadcasts: who inserts", () => {
  it("[P4-09] only an admin owner inserts, scheduled, as themself, with nothing sent", async () => {
    const [owner, support, other] = await Promise.all([admin(), admin("support"), admin()]);
    const s = await shopWithOwner();
    expect(await pgCode(() => insertAs(owner.scope, owner.id, "Hello", "Body"))).toBeUndefined();
    expect(await pgCode(() => insertAs(support.scope, support.id, "Hello", "Body"))).toBe(DENIED);
    expect(await pgCode(() => insertAs(s.scope, owner.id, "Hello", "Body"))).toBe(DENIED);
    expect(await pgCode(() => insertAs(owner.scope, other.id, "Hello", "Body"))).toBe(DENIED);
    expect(await pgCode(() => insertAs(owner.scope, owner.id, "Hello", "Body", "sending"))).toBe(
      DENIED,
    );
    // Columns outside the insert grant (counts, cursor, sent_at) can't be set at all.
    expect(
      await pgCode(() =>
        run(
          owner.scope,
          sql`INSERT INTO broadcasts (id, title, body, send_at, show_until, status, created_by, shops_reached)
              VALUES (${newId()}::uuid, 'Hello', 'Body', now() + interval '1 hour', now() + interval '2 days',
                      'scheduled', ${owner.id}::uuid, 5)`,
        ),
      ),
    ).toBe(DENIED);
    // The worker never creates one.
    expect(
      await pgCode(() =>
        run(
          WORKER,
          sql`INSERT INTO broadcasts (id, title, body, send_at, show_until, created_by)
              VALUES (${newId()}::uuid, 'Hello', 'Body', now() + interval '1 hour', now() + interval '2 days', NULL)`,
        ),
      ),
    ).toBe(DENIED);
  });
});

describe("[P4-09] broadcasts_status_guard: the admin owner's cancel (SHOULD 9)", () => {
  const cancel = (scope: Scope, id: string, by: string) =>
    run(
      scope,
      sql`UPDATE broadcasts SET status = 'cancelled', cancelled_by = ${by}::uuid, cancelled_at = now()
           WHERE id = ${id}::uuid`,
    );

  it("[P4-09] any admin owner cancels a scheduled broadcast before its send time, stamped by the database", async () => {
    const [author, second] = await Promise.all([admin(), admin()]);
    const id = await seed({ createdBy: author.id });
    expect(await pgCode(() => cancel(second.scope, id, second.id))).toBeUndefined();
    const row = await statusOf(id);
    expect(row?.status).toBe("cancelled");
    expect(row?.cancelled_at).not.toBeNull();
  });

  it("[P4-09] refused for a non-owner admin, for another cancelling id, and at or after the send time", async () => {
    const [owner, other, support] = await Promise.all([admin(), admin(), admin("support")]);
    const id = await seed({});
    // support: the policy hides the row (0 rows updated); the status is unchanged.
    await cancel(support.scope, id, support.id);
    expect((await statusOf(id))?.status).toBe("scheduled");
    expect(await pgCode(() => cancel(owner.scope, id, other.id))).toBe(DENIED);
    const due = await seed({ sendAt: "-1 second", showUntil: "6 days" });
    expect(await pgCode(() => cancel(owner.scope, due, owner.id))).toBe(NOT_READY);
  });

  it("[P4-09] guard uses clock_timestamp: cancel in a transaction begun before send_at, executed after it, refused", async () => {
    const owner = await admin();
    const id = await seed({ sendAt: "1 second" });
    const code = await pgCode(() =>
      withScope(owner.scope, async (tx) => {
        await tx.execute(sql`SELECT now()`);
        await tx.execute(sql`SELECT pg_sleep(1.3)`);
        await tx.execute(
          sql`UPDATE broadcasts SET status = 'cancelled', cancelled_by = ${owner.id}::uuid, cancelled_at = now()
               WHERE id = ${id}::uuid`,
        );
      }),
    );
    expect(code).toBe(NOT_READY);
    expect((await statusOf(id))?.status).toBe("scheduled");
  });

  it("[P4-09] the admin owner can't send, re-schedule or edit text", async () => {
    const owner = await admin();
    const id = await seed({});
    expect(
      await pgCode(() =>
        run(owner.scope, sql`UPDATE broadcasts SET status = 'sending' WHERE id = ${id}::uuid`),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(owner.scope, sql`UPDATE broadcasts SET title = 'Changed' WHERE id = ${id}::uuid`),
      ),
    ).toBe(DENIED);
  });
});

describe("[P4-09] broadcasts_status_guard: the send job (MUST 5)", () => {
  const set = (id: string, assignments: SQL) =>
    run(WORKER, sql`UPDATE broadcasts SET ${assignments} WHERE id = ${id}::uuid`);

  it("[P4-09] worker scheduled → sending only once due; sending → sending updates cursor and counts; → sent stamps sent_at", async () => {
    const early = await seed({ sendAt: "1 hour" });
    expect(await pgCode(() => set(early, sql`status = 'sending'`))).toBe(NOT_READY);

    const id = await seed({ sendAt: "-1 minute", showUntil: "6 days" });
    const cursor = newId();
    expect(await pgCode(() => set(id, sql`status = 'sending'`))).toBeUndefined();
    expect(
      await pgCode(() =>
        set(id, sql`send_cursor = ${cursor}::uuid, shops_reached = 100, recipients = 140`),
      ),
    ).toBeUndefined();
    expect((await statusOf(id))?.send_cursor).toBe(cursor);
    expect(await pgCode(() => set(id, sql`shops_reached = 99`))).toBe(DENIED);
    expect(await pgCode(() => set(id, sql`status = 'sent'`))).toBeUndefined();
    const row = await statusOf(id);
    expect(row?.status).toBe("sent");
    expect(row?.sent_at).not.toBeNull();
  });

  it("[P4-09] worker scheduled → sent refused; the worker never cancels", async () => {
    const id = await seed({ sendAt: "-1 minute", showUntil: "6 days" });
    expect(await pgCode(() => set(id, sql`status = 'sent'`))).toBe(DENIED);
    expect(await pgCode(() => set(id, sql`status = 'cancelled'`))).toBe(DENIED);
    expect(await pgCode(() => set(id, sql`cancelled_at = now()`))).toBe(DENIED);
    expect((await statusOf(id))?.status).toBe("scheduled");
  });

  it("[P4-09] cancelled → anything refused for app and worker; sent → cancelled refused", async () => {
    const owner = await admin();
    const cancelled = await seed({ status: "cancelled", sendAt: "-1 minute", showUntil: "6 days" });
    expect(await pgCode(() => set(cancelled, sql`status = 'sending'`))).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(
          owner.scope,
          sql`UPDATE broadcasts SET status = 'scheduled', cancelled_by = NULL, cancelled_at = NULL
               WHERE id = ${cancelled}::uuid`,
        ),
      ),
    ).toBe(DENIED);
    const sent = await seed({ status: "sent", sendAt: "-1 minute", showUntil: "6 days" });
    expect(
      await pgCode(() =>
        run(
          owner.scope,
          sql`UPDATE broadcasts SET status = 'cancelled', cancelled_by = ${owner.id}::uuid, cancelled_at = now()
               WHERE id = ${sent}::uuid`,
        ),
      ),
    ).toBe(DENIED);
    expect(await pgCode(() => set(sent, sql`status = 'sending'`))).toBe(DENIED);
  });

  it("[P4-09] text and times never change, whoever asks", async () => {
    const id = await seed({ sendAt: "-1 minute", showUntil: "6 days" });
    expect(await pgCode(() => set(id, sql`title = 'Other'`))).toBe(DENIED);
    expect(await pgCode(() => set(id, sql`send_at = now() + interval '1 day'`))).toBe(DENIED);
  });
});

describe("[P4-09] broadcasts RLS: shop reads through app_read_shop_id (SHOULD 12)", () => {
  type Seen = { id: string };
  const seen = (scope: Scope) => rows<Seen>(scope, sql`SELECT id FROM broadcasts ORDER BY id`);
  const deliveries = (scope: Scope) =>
    rows<{ broadcast_id: string; shop_id: string }>(
      scope,
      sql`SELECT broadcast_id, shop_id FROM broadcast_shops`,
    );

  it("[P4-09] shop A reads its delivered, sent, still-showing banner; other shop sees nothing (cross-shop)", async () => {
    const [a, b] = await Promise.all([shopWithOwner(), shopWithOwner()]);
    const live = await seed({ status: "sent", sendAt: "-1 hour", showUntil: "6 days" });
    const ended = await seed({ status: "sent", sendAt: "-8 days", showUntil: "-1 hour" });
    const sending = await seed({ status: "sending", sendAt: "-1 minute", showUntil: "6 days" });
    for (const id of [live, ended, sending]) await deliver(id, a.shop.id);

    expect((await seen(a.scope)).map((r) => r.id)).toEqual([live]);
    expect((await deliveries(a.scope)).map((r) => r.shop_id)).toEqual([
      a.shop.id,
      a.shop.id,
      a.shop.id,
    ]);
    expect(await seen(b.scope)).toEqual([]);
    expect(await deliveries(b.scope)).toEqual([]);
    // A staff member of shop A reads it too; a customer never does.
    const staff = await makeUser();
    await makeStaff(a.shop.id, staff.id, "staff");
    const staffScope = mintShopScope({ userId: staff.id, shopId: a.shop.id, role: "staff" });
    expect((await seen(staffScope)).map((r) => r.id)).toEqual([live]);
    const customer = await makeUser();
    expect(await seen(mintCustomerScope({ userId: customer.id }))).toEqual([]);
  });

  it("[P4-09] view-as admin reads the banner via app_read_shop_id; the other shop's stays hidden", async () => {
    const [a, b] = await Promise.all([shopWithOwner(), shopWithOwner()]);
    const forA = await seed({ status: "sent", sendAt: "-1 hour", showUntil: "6 days" });
    const forB = await seed({ status: "sent", sendAt: "-1 hour", showUntil: "6 days" });
    await deliver(forA, a.shop.id);
    await deliver(forB, b.shop.id);

    const support = await makeUser();
    await makeAdmin(support.id, "support");
    const sessionId = newId();
    await db().execute(sql`
      INSERT INTO sessions (id, user_id, token, expires_at)
      VALUES (${sessionId}::uuid, ${support.id}::uuid, ${`t_${newId()}`}, now() + interval '1 hour')`);
    const viewSessionId = newId();
    await db().execute(sql`
      INSERT INTO admin_view_sessions (id, admin_user_id, shop_id, auth_session_id, expires_at)
      VALUES (${viewSessionId}::uuid, ${support.id}::uuid, ${a.shop.id}::uuid, ${sessionId}::uuid,
              now() + interval '30 minutes')`);
    const view = mintViewAsScope({
      userId: support.id,
      adminRole: "support",
      shopId: a.shop.id,
      viewSessionId,
    });
    expect((await seen(view)).map((r) => r.id)).toEqual([forA]);
    expect((await deliveries(view)).map((r) => r.broadcast_id)).toEqual([forA]);
    // Support outside a view reads no broadcast at all.
    expect(await seen(mintAdminScope({ userId: support.id, role: "support" }))).toEqual([]);
  });

  it("[P4-09] the admin owner reads every broadcast and delivery; the web role never writes a delivery", async () => {
    const owner = await admin();
    const a = await shopWithOwner();
    const id = await seed({});
    const sent = await seed({ status: "sent", sendAt: "-1 hour", showUntil: "6 days" });
    await deliver(sent, a.shop.id);
    const ids = (await seen(owner.scope)).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([id, sent]));
    expect((await deliveries(owner.scope)).some((r) => r.broadcast_id === sent)).toBe(true);
    for (const scope of [owner.scope, a.scope]) {
      expect(
        await pgCode(() =>
          run(
            scope,
            sql`INSERT INTO broadcast_shops (broadcast_id, shop_id) VALUES (${id}::uuid, ${a.shop.id}::uuid)`,
          ),
        ),
      ).toBe(DENIED);
      expect(
        await pgCode(() =>
          run(scope, sql`DELETE FROM broadcast_shops WHERE shop_id = ${a.shop.id}::uuid`),
        ),
      ).toBe(DENIED);
    }
    // The send job inserts, once per shop.
    const inserted = await rows<{ shop_id: string }>(
      WORKER,
      sql`INSERT INTO broadcast_shops (broadcast_id, shop_id) VALUES (${id}::uuid, ${a.shop.id}::uuid)
          ON CONFLICT DO NOTHING RETURNING shop_id`,
    );
    expect(inserted).toHaveLength(1);
    const again = await rows<{ shop_id: string }>(
      WORKER,
      sql`INSERT INTO broadcast_shops (broadcast_id, shop_id) VALUES (${id}::uuid, ${a.shop.id}::uuid)
          ON CONFLICT DO NOTHING RETURNING shop_id`,
    );
    expect(again).toHaveLength(0);
  });
});

describe("[P4-09] listing_category_in_use (SHOULD 12)", () => {
  const inUse = (scope: Scope, slugs: string[]) =>
    rows<{ slug: string; n: number }>(
      scope,
      sql`SELECT slug, n FROM listing_category_in_use(${sql.raw(
        `ARRAY[${slugs.map((s) => `'${s.replace(/'/g, "''")}'`).join(",")}]::text[]`,
      )})`,
    );

  async function listing(category: string, status: string) {
    const seller = await makeUser({ password: null });
    await makeCustomerProfile(seller.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
    await db().execute(
      sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted)
          VALUES (${seller.id}, ${newId().replace(/-/g, "").slice(-12)}, 3)`,
    );
    await db().execute(
      sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
            seller_type, expires_at, ended_at)
          VALUES (${newId()}, ${seller.id}, ${status}::listing_status, 'Oak table', 'Solid oak, seats four.', 4500,
            ${category}, 'Leeds', 'private', now() + interval '30 days',
            ${status === "sold" || status === "removed" ? sql`now()` : sql`NULL`})`,
    );
  }

  it("[P4-09] returns counts only, for pending_review and active listings, per requested slug", async () => {
    const mod = await admin("moderator");
    const cat = `cat_${newId().replace(/-/g, "").slice(-10)}`;
    await listing(cat, "active");
    await listing(cat, "pending_review");
    await listing(cat, "sold");
    await listing(cat, "removed");
    const other = `${cat}_none`;
    expect(await inUse(mod.scope, [cat, other, cat])).toEqual(
      [
        { slug: cat, n: 2 },
        { slug: other, n: 0 },
      ].sort((x, y) => x.slug.localeCompare(y.slug)),
    );
    const owner = await admin("owner");
    expect((await inUse(owner.scope, [cat]))[0]?.n).toBe(2);
  });

  it("[P4-09] refuses 31 slugs, a bad slug and a non-admin; EXECUTE revoked from PUBLIC", async () => {
    const owner = await admin("owner");
    const support = await admin("support");
    const s = await shopWithOwner();
    const many = Array.from({ length: 31 }, (_, i) => `c${i}`);
    expect(await pgCode(() => inUse(owner.scope, many))).toBe(INVALID);
    expect(await pgCode(() => inUse(owner.scope, many.slice(0, 30)))).toBeUndefined();
    expect(await pgCode(() => inUse(owner.scope, ["Bad-Slug"]))).toBe(INVALID);
    expect(await pgCode(() => inUse(owner.scope, ["ok", "1x"]))).toBe(INVALID);
    expect(await pgCode(() => inUse(support.scope, ["bikes"]))).toBe(DENIED);
    expect(await pgCode(() => inUse(s.scope, ["bikes"]))).toBe(DENIED);
    const customer = await makeUser();
    expect(await pgCode(() => inUse(mintCustomerScope({ userId: customer.id }), ["bikes"]))).toBe(
      DENIED,
    );
    const [acl] = (await db().execute(sql`
      SELECT has_function_privilege('moz_auth', 'public.listing_category_in_use(text[])', 'EXECUTE') AS auth,
             has_function_privilege('moz_worker', 'public.listing_category_in_use(text[])', 'EXECUTE') AS worker,
             p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig AS config
        FROM pg_proc p WHERE p.proname = 'listing_category_in_use'`)) as unknown as {
      auth: boolean;
      worker: boolean;
      definer: boolean;
      owner: string;
      config: string[];
    }[];
    expect(acl).toMatchObject({ auth: false, worker: false, definer: true, owner: "moz_listing" });
    expect(acl?.config).toContain("search_path=pg_catalog, public, pg_temp");
  });
});

describe("[P4-09] broadcasts retention guard (NOTE 18)", () => {
  it("[P4-09] the worker deletes a broadcast and its deliveries only 24 months after show_until", async () => {
    const s = await shopWithOwner();
    const young = await seed({
      status: "sent",
      sendAt: "-23 months",
      showUntil: "-23 months 1 day",
    });
    const old = await seed({ status: "sent", sendAt: "-25 months", showUntil: "-25 months 1 day" });
    await deliver(young, s.shop.id);
    await deliver(old, s.shop.id);
    expect(
      await pgCode(() =>
        run(WORKER, sql`DELETE FROM broadcast_shops WHERE broadcast_id = ${young}::uuid`),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() => run(WORKER, sql`DELETE FROM broadcasts WHERE id = ${young}::uuid`)),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        run(WORKER, sql`DELETE FROM broadcast_shops WHERE broadcast_id = ${old}::uuid`),
      ),
    ).toBeUndefined();
    expect(
      await pgCode(() => run(WORKER, sql`DELETE FROM broadcasts WHERE id = ${old}::uuid`)),
    ).toBeUndefined();
    const owner = await admin();
    expect(
      await pgCode(() => run(owner.scope, sql`DELETE FROM broadcasts WHERE id = ${young}::uuid`)),
    ).toBe(DENIED);
  });
});
