import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { generateShopCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import { mintAdminScope, mintShopScope, type Scope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { shops, shopStaff } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { makeAdmin, makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * P1-A close (security review SEC-M2): `shops_own_update` lets a shop's whole team update its shop row, so a
 * BEFORE UPDATE guard (drizzle/0023) decides the columns: the shop owner edits the Settings fields (PRODUCT §14,
 * VAT details included), staff edit nothing, and status, shop code and slug are the admins' (owner/support,
 * `shops_admin_write`).
 */
async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

const DENIED = "42501";

/** Every shops column, by who may write it. A new column fails this test until it is classified here (and, if
 *  the shop owner may change it, added to `owner_writable` in the trigger). */
const CLASSIFIED = {
  // closed_at (P1-16): stamped by the shops_closed_at trigger from status; a value the web role sends is replaced.
  // archived_at (P2-12): the worker's archive stamp only (shops_status_guard, 0059).
  // country (DI-01, 0145): set at approval from applications.country; the shop's team never changes it.
  adminOnly: [
    "id",
    "slug",
    "shop_code",
    "status",
    "created_at",
    "closed_at",
    "archived_at",
    "country",
  ],
  // P2-05: the images job sets a photo's URL and upload together (worker); the owner may only clear a pair.
  workerPhotos: ["logo_url", "logo_upload_id", "cover_url", "cover_upload_id"],
  ownerWritable: [
    "name",
    "trading_name",
    "category",
    "description",
    "address_line1",
    "address_line2",
    "town",
    "postcode",
    "location",
    "google_place_id",
    "phone",
    "vat_number",
    // P2-02 added it admin-only; P2-05's Settings editor makes it the owner's (0044).
    "quick_picks",
    // P2-05 notification preferences (0046), owner-writable in the guard.
    "notify_requests",
    "notify_owner_approvals",
    "notify_feedback",
    "weekly_email",
    // fix-qa-1212 Visitor 3 (0135): the shop's social links, edited in Settings.
    "social_links",
  ],
  // weekly_email_enabled_at (P3-14, 0116): set by its trigger when weekly_email goes off → on; nobody writes it.
  dbMaintained: ["updated_at", "weekly_email_enabled_at"],
} as const;

type ShopSet = Partial<typeof shops.$inferInsert>;

const update = (scope: Scope, id: ShopId, set: ShopSet) =>
  withScope(scope, (q) =>
    q.update(shops).set(set).where(eq(shops.id, id)).returning({ id: shops.id }),
  );

async function team() {
  const [shop, owner, staffer] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
  ]);
  return {
    shop,
    owner: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: staffer.id, shopId: shop.id, role: "staff" }),
  };
}

const ADMIN_ONLY_SETS: ShopSet[] = [
  { status: "suspended" },
  { shopCode: generateShopCode() },
  { slug: "taken-over" },
  { createdAt: new Date("2020-01-01T00:00:00Z") },
  { name: "Renamed", status: "closed" },
  { country: "SA" },
];

describe("[P1-02] shops: who may change which column (P1-A close, security review SEC-M2)", () => {
  it("classifies every shops column (catalog)", async () => {
    const rows = await db().execute<{ column_name: string }>(
      sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'shops' ORDER BY column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(Object.values(CLASSIFIED).flat().sort());
  });

  it("lets the shop owner edit the Settings fields, VAT details included", async () => {
    const t = await team();
    const set = {
      name: "Brew & Bake",
      tradingName: "Brew and Bake Ltd",
      description: "Coffee and pastries.",
      town: "Leeds",
      postcode: "LS1 4AP",
      phone: "+441132000000",
      vatNumber: "GB123456789",
      quickPicks: [{ label: "Flat white", pricePence: 340 }],
    } satisfies ShopSet;
    expect(await update(t.owner, t.shop.id, set)).toHaveLength(1);
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row).toMatchObject(set);
  });

  it("refuses the shop owner changing status, shop code, slug or created_at", async () => {
    const t = await team();
    for (const set of ADMIN_ONLY_SETS) {
      expect(await pgCode(() => update(t.owner, t.shop.id, set)), JSON.stringify(set)).toBe(DENIED);
    }
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row).toMatchObject({ status: "active", shopCode: t.shop.shopCode, slug: t.shop.slug });
  });

  it("[P2-05] lets the shop owner set the social links (fix-qa-1212, 0135); refuses staff", async () => {
    const t = await team();
    const set = {
      socialLinks: { instagram: "https://www.instagram.com/brew.bake" },
    } satisfies ShopSet;
    expect(await pgCode(() => update(t.staff, t.shop.id, set))).toBe(DENIED);
    expect(await update(t.owner, t.shop.id, set)).toHaveLength(1);
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row?.socialLinks).toEqual(set.socialLinks);
  });

  it("[P3-14] refuses the owner writing weekly_email_enabled_at; turning the email back on sets it", async () => {
    const t = await team();
    const at = { weeklyEmailEnabledAt: new Date("2020-01-01T00:00:00Z") };
    expect(await pgCode(() => update(t.owner, t.shop.id, at))).toBe(DENIED);
    expect(await pgCode(() => update(t.owner, t.shop.id, { weeklyEmail: false }))).toBeUndefined();
    expect(await pgCode(() => update(t.owner, t.shop.id, { weeklyEmail: true }))).toBeUndefined();
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row?.weeklyEmailEnabledAt).toBeInstanceOf(Date);
    expect(row?.weeklyEmailEnabledAt?.getFullYear()).not.toBe(2020);
  });

  it("[P2-05] refuses the owner setting a photo URL or upload; lets them clear a photo pair", async () => {
    const t = await team();
    await db()
      .update(shops)
      .set({ logoUrl: "https://cdn.example/old-logo.webp", coverUrl: "https://cdn.example/c.webp" })
      .where(eq(shops.id, t.shop.id));
    for (const set of [
      { logoUrl: "https://evil.example/x.png" },
      { coverUrl: "https://evil.example/y.png" },
      { logoUploadId: newId() },
      { logoUrl: null, coverUrl: "https://evil.example/y.png" },
    ] satisfies ShopSet[]) {
      expect(await pgCode(() => update(t.owner, t.shop.id, set)), JSON.stringify(set)).toBe(DENIED);
    }
    expect(await update(t.owner, t.shop.id, { logoUrl: null, logoUploadId: null })).toHaveLength(1);
    expect(await pgCode(() => update(t.staff, t.shop.id, { coverUrl: null }))).toBe(DENIED);
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row).toMatchObject({ logoUrl: null, coverUrl: "https://cdn.example/c.webp" });
  });

  it("refuses staff changing any column of their shop", async () => {
    const t = await team();
    for (const set of [
      ...ADMIN_ONLY_SETS,
      { name: "Staff Rename" },
      { logoUrl: "https://evil.example/x.png" },
      { vatNumber: "GB000000000" },
    ] satisfies ShopSet[]) {
      expect(await pgCode(() => update(t.staff, t.shop.id, set)), JSON.stringify(set)).toBe(DENIED);
    }
    const [row] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
    expect(row).toMatchObject({ name: t.shop.name, logoUrl: t.shop.logoUrl });
  });

  it.each(["owner", "staff"] as const)(
    "[P5-14] a removed %s neither locks nor changes the shop with a scope from before the removal, and sees no team row but their own",
    async (role) => {
      const [t, user] = await Promise.all([team(), makeUser()]);
      const row = await makeStaff(t.shop.id, user.id, role);
      const scope = mintShopScope({ userId: user.id, shopId: t.shop.id, role });
      const teamRows = () =>
        withScope(scope, (q) =>
          q
            .select({ id: shopStaff.id, active: shopStaff.active })
            .from(shopStaff)
            .where(eq(shopStaff.shopId, t.shop.id)),
        );
      // FOR UPDATE also needs the UPDATE policy, so this proves the lock, not a plain read of the shop's public row.
      const lockShop = () =>
        withScope(scope, (q) =>
          q.select().from(shops).where(eq(shops.id, t.shop.id)).for("update"),
        );
      // The same scope works while the person is on the team, so the refusals below come from `active` alone.
      expect(await lockShop()).toHaveLength(1);
      if (role === "owner")
        expect(await update(scope, t.shop.id, { name: "Before removal" })).toHaveLength(1);
      const before = await teamRows();
      expect(before).toContainEqual({ id: row.id, active: true });
      expect(before.length).toBeGreaterThan(1);

      await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, row.id));

      expect(await lockShop()).toEqual([]);
      // `shop_staff_own` lets everyone read their own row, active or not; the colleagues' rows are gone.
      expect(await teamRows()).toEqual([{ id: row.id, active: false }]);
      for (const set of [
        { name: "Back again" },
        { logoUrl: null, logoUploadId: null },
        { vatNumber: "GB000000000" },
        ...ADMIN_ONLY_SETS,
      ] satisfies ShopSet[]) {
        expect(await update(scope, t.shop.id, set), JSON.stringify(set)).toEqual([]);
      }
      const [after] = await db().select().from(shops).where(eq(shops.id, t.shop.id));
      expect(after?.name).toBe(role === "owner" ? "Before removal" : t.shop.name);
      expect(after).toMatchObject({ status: "active", vatNumber: null });
    },
  );

  it("refuses an owner of another shop (RLS), and leaves admin owner/support free", async () => {
    const [t, other] = await Promise.all([team(), team()]);
    expect(await update(other.owner, t.shop.id, { name: "Hijack" })).toHaveLength(0);
    for (const role of ["owner", "support"] as const) {
      const user = await makeUser();
      await makeAdmin(user.id, role);
      const admin = mintAdminScope({ userId: user.id, role });
      // P2-12: a move to `suspended` needs an open suspension, and plan-state moves are the worker's
      // (admin-shops.test.ts, security review SR-M1); the shop's other columns stay the admin's.
      expect(await update(admin, t.shop.id, { name: `By ${role}` })).toHaveLength(1);
    }
  });
});
