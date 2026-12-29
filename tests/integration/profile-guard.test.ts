import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { generateMemberId } from "@/lib/codes";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles } from "@/server/db/schema";
import { withScope } from "@/server/repos/_base";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * P1-04 (security design check M5): customer_profiles is "own row FOR ALL" under RLS, so a guard trigger (0020)
 * decides the columns. member_id, user_id, created_at and a set age_declared_at never change, for any role; a
 * customer may change only the profile fields and can't set the 18+ columns or the 13+ time.
 */

const CLASSIFIED = {
  identity: ["user_id", "member_id"],
  customerWritable: [
    "full_name",
    "phone_enc",
    "phone_key_id",
    "phone_hash",
    "birthday_day",
    "birthday_month",
    "sound_on",
    "reduce_motion",
    // IC-4 (0164): only as a pair, and only with this transaction's time.
    "terms_version",
    "terms_agreed_at",
  ],
  dbMaintained: ["updated_at"],
  serverOwned: [
    "is_adult_confirmed",
    "adult_confirmed_at",
    "age_declared_at",
    "created_at",
    "erased_at",
  ],
} as const;

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function profiled() {
  const user = await makeUser();
  const row = await makeCustomerProfile(user.id, { ageDeclaredAt: new Date() });
  return { row, scope: mintCustomerScope({ userId: user.id }) };
}

const update = (
  scope: ReturnType<typeof mintCustomerScope>,
  set: Partial<typeof customerProfiles.$inferInsert>,
) =>
  withScope(scope, (q) =>
    q
      .update(customerProfiles)
      .set(set)
      .where(eq(customerProfiles.userId, scope.userId))
      .returning({ userId: customerProfiles.userId }),
  );

describe("[P1-04] customer_profiles guard", () => {
  it("classifies every customer_profiles column (catalog)", async () => {
    const rows = await db().execute<{ column_name: string }>(
      sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'customer_profiles' ORDER BY column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(Object.values(CLASSIFIED).flat().sort());
  });

  it("lets a customer change their name, birthday and preferences", async () => {
    const p = await profiled();
    expect(
      await update(p.scope, {
        fullName: "Aisha K",
        birthdayDay: 1,
        birthdayMonth: 3,
        soundOn: false,
      }),
    ).toHaveLength(1);
  });

  it("refuses a customer setting the 18+ flag, the 13+ time or the creation time", async () => {
    const p = await profiled();
    for (const set of [
      { isAdultConfirmed: true },
      { adultConfirmedAt: new Date() },
      { ageDeclaredAt: new Date("2020-01-01T00:00:00Z") },
      { createdAt: new Date("2020-01-01T00:00:00Z") },
      { erasedAt: new Date() },
    ] satisfies Partial<typeof customerProfiles.$inferInsert>[]) {
      expect(await pgCode(() => update(p.scope, set)), JSON.stringify(set)).toMatch(
        /^(42501|23001)$/,
      );
    }
  });

  it("never changes member_id or user_id, for any role (owner included)", async () => {
    const p = await profiled();
    expect(await pgCode(() => update(p.scope, { memberId: generateMemberId() }))).toBe("23001");
    expect(
      await pgCode(() =>
        db()
          .update(customerProfiles)
          .set({ memberId: generateMemberId() })
          .where(eq(customerProfiles.userId, p.row.userId)),
      ),
    ).toBe("23001");
    const [row] = await db()
      .select({ memberId: customerProfiles.memberId })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, p.row.userId));
    expect(row?.memberId).toBe(p.row.memberId);
  });

  it("refuses a customer inserting a profile that claims 18+ or a back-dated 13+ declaration", async () => {
    for (const over of [
      { isAdultConfirmed: true, ageDeclaredAt: sql`now()` },
      { ageDeclaredAt: new Date("2020-01-01T00:00:00Z") },
      {},
    ]) {
      const user = await makeUser();
      const scope = mintCustomerScope({ userId: user.id });
      const insert = () =>
        withScope(scope, (q) =>
          q.insert(customerProfiles).values({
            userId: user.id,
            fullName: "Test",
            memberId: generateMemberId(),
            ...over,
          } as typeof customerProfiles.$inferInsert),
        );
      expect(await pgCode(insert), JSON.stringify(Object.keys(over))).toBe("42501");
    }
  });

  it("keeps phone ciphertext, key id and blind index together", async () => {
    const p = await profiled();
    expect(await pgCode(() => update(p.scope, { phoneEnc: "v1.AAAA", phoneKeyId: null }))).toBe(
      "23514",
    );
  });
});

describe("[IC-4] customer_profiles guard: the Terms of Use agreement (0164)", () => {
  const OLD = new Date("2026-01-01T00:00:00Z");
  const stored = async (userId: string) =>
    (
      await db()
        .select({ version: customerProfiles.termsVersion, at: customerProfiles.termsAgreedAt })
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, userId))
    )[0];
  const agree = (scope: ReturnType<typeof mintCustomerScope>, version: string) =>
    withScope(scope, (q) =>
      q
        .update(customerProfiles)
        .set({ termsVersion: version, termsAgreedAt: sql`now()` })
        .where(eq(customerProfiles.userId, scope.userId)),
    );

  it("[IC-4] a customer records a version with this moment, and a newer one later", async () => {
    const p = await profiled();
    for (const version of ["2026-12-29", "2027-02-01"]) {
      await agree(p.scope, version);
      const row = await stored(p.row.userId);
      expect(row?.version).toBe(version);
      expect(Date.now() - (row?.at?.getTime() ?? 0)).toBeLessThan(60_000);
    }
  });

  it("[IC-4] refuses another time, half a pair, a version without a new time, and taking it back", async () => {
    const p = await profiled();
    const never = { termsVersion: "2026-12-29", termsAgreedAt: OLD };
    expect(await pgCode(() => update(p.scope, never))).toBe("42501");
    expect(await pgCode(() => update(p.scope, { termsVersion: "2026-12-29" }))).toBe("42501");
    await agree(p.scope, "2026-12-29");
    const before = await stored(p.row.userId);
    for (const set of [
      { termsVersion: "2027-02-01" },
      { termsAgreedAt: OLD },
      { termsVersion: null },
      { termsAgreedAt: null },
      { termsVersion: null, termsAgreedAt: null },
    ])
      expect(await pgCode(() => update(p.scope, set)), JSON.stringify(set)).toBe("42501");
    expect(await stored(p.row.userId)).toEqual(before);
    // Any other change leaves the agreement as it was.
    await update(p.scope, { fullName: "Aisha K" });
    expect(await stored(p.row.userId)).toEqual(before);
  });

  it("[IC-4] refuses an empty or over-long version, and half a pair from any role", async () => {
    const p = await profiled();
    for (const version of ["", "x".repeat(33)])
      expect(await pgCode(() => agree(p.scope, version)), version).toBe("23514");
    for (const set of [{ termsVersion: "2026-12-29" }, { termsAgreedAt: OLD }])
      expect(
        await pgCode(() =>
          db().update(customerProfiles).set(set).where(eq(customerProfiles.userId, p.row.userId)),
        ),
        JSON.stringify(set),
      ).toBe("23514");
  });

  it("[IC-4] never changes another customer's agreement", async () => {
    const [p, other] = await Promise.all([profiled(), profiled()]);
    const rows = await withScope(p.scope, (q) =>
      q
        .update(customerProfiles)
        .set({ termsVersion: "2026-12-29", termsAgreedAt: sql`now()` })
        .where(eq(customerProfiles.userId, other.row.userId))
        .returning({ userId: customerProfiles.userId }),
    );
    expect(rows).toEqual([]);
    expect((await stored(other.row.userId))?.version).toBeNull();
  });

  it("[IC-4] on a new profile: none (the release before this one) or this moment, never another time", async () => {
    const insert = async (over: Record<string, unknown>) => {
      const user = await makeUser();
      return withScope(mintCustomerScope({ userId: user.id }), (q) =>
        q.insert(customerProfiles).values({
          userId: user.id,
          fullName: "Test",
          memberId: generateMemberId(),
          ageDeclaredAt: sql`now()`,
          ...over,
        }),
      );
    };
    const version = "2026-12-29";
    expect(await pgCode(() => insert({}))).toBeUndefined();
    expect(
      await pgCode(() => insert({ termsVersion: version, termsAgreedAt: sql`now()` })),
    ).toBeUndefined();
    expect(await pgCode(() => insert({ termsVersion: version, termsAgreedAt: OLD }))).toBe("42501");
    expect(await pgCode(() => insert({ termsVersion: version }))).toBe("42501");
  });
});
