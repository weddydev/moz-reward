import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CONSENT_VERSION_HISTORY, SHOP_TERMS_VERSION } from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { applications } from "@/server/db/schema";
import { transaction, withScope } from "@/server/repos/_base";
import { insertApplication, markApplicationConfirmed } from "@/server/repos/applications";
import { ipKey, LOCAL_IP, limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { TURNSTILE_BYPASS_TOKEN } from "@/server/security/turnstile";
import { fakeEmail } from "@/server/testing/factories";
import { authzMatrix, ROLES, world } from "./harness";

// Outside a request: no headers (so the client IP is "local": no per-IP bucket in the service).
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { findJoinPostcodeAction, submitApplicationAction } =
  await import("@/features/registration/actions");

/**
 * [P2-08] The `/join` actions are public by design (PRODUCT §15): anyone may apply, signed in or not, and applying
 * never touches the caller's account. What the public scope can do in the database is the real wall, tested
 * below: append an application (its form columns only) and its confirmation job, never read or change one.
 * Behaviour (limits, duplicates, Turnstile) is proven in tests/integration/registration.test.ts.
 */
beforeAll(async () => {
  await limiterRedis().del(limiterKey(ipKey("action:registration.postcode", LOCAL_IP)));
});

const form = () => ({
  submissionId: newId(),
  businessName: "Matrix Café",
  tradingName: "",
  category: "cafe",
  ownerName: "Matrix Owner",
  email: fakeEmail("join-matrix"),
  phone: "07911 123456",
  addressLine1: "1 Test Street",
  addressLine2: "",
  town: "London",
  postcode: "NW1 7JR",
  pin: null,
  googleBusinessLink: "",
  companiesHouseNumber: "",
  plan: "monthly" as const,
  termsAccepted: true,
  termsVersion: SHOP_TERMS_VERSION,
  turnstileToken: TURNSTILE_BYPASS_TOKEN,
});

authzMatrix("submitApplicationAction", {
  allow: ROLES,
  run: () => submitApplicationAction(form()),
});

authzMatrix("findJoinPostcodeAction", {
  allow: ROLES,
  run: () => findJoinPostcodeAction({ postcode: "NW1 7JR" }),
});

describe("[P2-08] the database walls around applications", () => {
  const visitor = publicScope("test: /join visitor");
  const payload = () => {
    const f = form();
    return {
      ...f,
      email: f.email.toLowerCase(),
      phone: "+447911123456",
      tradingName: null,
      addressLine2: null,
      googleBusinessLink: null,
      companiesHouseNumber: null,
      category: "cafe" as const,
    };
  };
  const sqlState = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (err) {
      return (err as { cause?: { code?: string } }).cause?.code ?? "?";
    }
  };

  it("the public scope can't read applications, not even the one it just wrote", async () => {
    const id = newId();
    await transaction(visitor, (tx) =>
      insertApplication(visitor, tx, {
        id,
        submissionId: newId(),
        payload: payload(),
        termsAcceptedAt: new Date(),
        termsVersion: SHOP_TERMS_VERSION,
      }),
    );
    // P2-09 granted moz_app SELECT for the admin readers (owner/support/finance); RLS shows the public scope nothing.
    expect(await withScope(visitor, (q) => q.select().from(applications))).toEqual([]);
    expect(await db().select().from(applications)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, status: "pending" })]),
    );
  });

  it("the public scope can't set the status, times or confirmation stamp (no column privilege)", async () => {
    const p = payload();
    const attempt = (extra: Record<string, unknown>) =>
      withScope(visitor, (q) =>
        q.insert(applications).values({
          id: newId(),
          email: p.email,
          businessName: p.businessName,
          plan: "monthly",
          payload: p,
          submissionId: newId(),
          termsAcceptedAt: new Date(),
          termsVersion: SHOP_TERMS_VERSION,
          ...extra,
        }),
      );
    expect(await sqlState(attempt({ status: "approved" }))).toBe("42501");
    expect(await sqlState(attempt({ dedupeUntil: new Date() }))).toBe("42501");
  });

  it("signed-in scopes (customer, shop, admin) can't write applications: only the public page does", async () => {
    const w = await world();
    const customer = w.principals.customer;
    const owner = w.principals.owner_own_shop;
    const admin = w.principals.admin_owner;
    if (!customer || !owner || !admin) throw new Error("world principals");
    for (const scope of [
      mintCustomerScope({ userId: customer.userId }),
      mintShopScope({ userId: owner.userId, shopId: w.shopA.id, role: "owner" }),
      mintAdminScope({ userId: admin.userId, role: "owner" }),
    ]) {
      const state = await sqlState(
        withScope(scope, (q) =>
          q.execute(
            // The same statement the public scope runs (a known terms version included, so the scope is the only
            // thing refused), under a tenant scope's settings.
            insertSql(newId(), payload(), SHOP_TERMS_VERSION),
          ),
        ),
      );
      expect(state, scope.kind).toBe("42501");
    }
  });

  /** [P5-14] C-313: the INSERT policy needs a Shop Terms version the registry knows (0147). */
  it("[P5-14] an application without a known Shop Terms version is refused by the database (C-313)", async () => {
    const attempt = (version: string | null | undefined) =>
      sqlState(withScope(visitor, (q) => q.execute(insertSql(newId(), payload(), version))));
    expect(await attempt(undefined), "column left out").toBe("42501");
    expect(await attempt(null), "NULL").toBe("42501");
    for (const version of ["", " ", "v0", "2026-01-01", `${SHOP_TERMS_VERSION} `, "x".repeat(33)]) {
      expect(await attempt(version), JSON.stringify(version)).toBe("42501");
    }
    // Every version ever shipped is taken, not only today's: while a new wording deploys, the release still running
    // sends the one before.
    for (const version of CONSENT_VERSION_HISTORY["shop-terms"]) {
      expect(await attempt(version), version).toBe("ok");
    }
  });

  it("[P5-14] the policy's versions are exactly the registry's (a new wording needs a migration)", async () => {
    const [policy] = await db().execute<{ check: string }>(sql`
      SELECT with_check AS "check" FROM pg_policies
       WHERE tablename = 'applications' AND policyname = 'applications_public_insert'`);
    const list = /terms_version = (?:ANY \(ARRAY\[(.+?)\]\)|('[^']*'::text))/.exec(
      policy?.check ?? "",
    );
    const versions = [...(list?.[1] ?? list?.[2] ?? "").matchAll(/'([^']*)'::text/g)].map(
      (m) => m[1],
    );
    expect(
      versions.sort(),
      "append the version to applications_public_insert in the same release (drizzle/0147, src/lib/consent-versions.ts)",
    ).toEqual([...CONSENT_VERSION_HISTORY["shop-terms"]].sort());
  });

  it("[P5-14] it is the only policy that lets a row in: a second INSERT or ALL policy would bypass its check", async () => {
    // Permissive policies are OR-ed, so any other one that covers INSERT widens what the web role may write.
    const inserting = await db().execute<{ policyname: string }>(sql`
      SELECT policyname FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'applications' AND cmd IN ('INSERT', 'ALL')`);
    expect(inserting.map((p) => p.policyname)).toEqual(["applications_public_insert"]);
  });

  it("[P5-14] a row from before versions (NULL) is untouched: an admin still rejects it, the worker still stamps it", async () => {
    const w = await world();
    const admin = w.principals.admin_owner;
    if (!admin) throw new Error("world principals");
    const id = newId();
    // As the table owner: how such a row exists today (written before 0137).
    await db().execute(insertSql(id, payload(), null));
    await markApplicationConfirmed(systemScope("test: C-313 old row"), id);
    const rejected = await withScope(mintAdminScope({ userId: admin.userId, role: "owner" }), (q) =>
      q.execute(sql`
        UPDATE applications SET status = 'rejected', rejection_reason = 'Outside the area we cover',
          reviewed_by = ${admin.userId}, reviewed_at = now()
         WHERE id = ${id} RETURNING id`),
    );
    expect(rejected).toHaveLength(1);
    const [row] = await db().select().from(applications).where(eq(applications.id, id));
    expect(row).toMatchObject({ status: "rejected", termsVersion: null });
    expect(row?.confirmationSentAt).toBeInstanceOf(Date);
  });

  it("[P5-14] the version's length CHECK is validated, so it holds for the old rows too", async () => {
    const [check] = await db().execute<{ convalidated: boolean }>(sql`
      SELECT convalidated FROM pg_constraint WHERE conname = 'applications_terms_version_length'`);
    expect(check?.convalidated).toBe(true);
  });
});

/** `version` undefined leaves the column out (the statement of a release from before 0137). */
function insertSql(
  id: string,
  p: { email: string; businessName: string },
  version: string | null | undefined,
) {
  const column = version === undefined ? sql`` : sql`, terms_version`;
  const value = version === undefined ? sql`` : sql`, ${version}`;
  return sql`INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at${column})
    VALUES (${id}, ${p.email}, ${p.businessName}, 'monthly', ${JSON.stringify(p)}::jsonb, ${newId()}, now()${value})`;
}
