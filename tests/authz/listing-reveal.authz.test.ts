import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POST as revealRoute } from "@/app/api/market/reveal/route";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { REVIEW_LISTING_IDS } from "@/server/auth/review-account";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, listings, userBlocks } from "@/server/db/schema";
import { env } from "@/server/env";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { sealSampleNumbers } from "@/server/services/review-numbers";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { authzMatrix, world } from "./harness";

/**
 * P4-03 step D (plan §7 authz matrix): `POST /api/market/reveal` is for a signed-in customer account only (staff and
 * admin accounts refused, `decideMarketCustomer`; a staff member whose membership ended is a customer again), while
 * the marketplace is on. The allowed cases (18+ confirmed) name a random listing: NOT_FOUND, nothing counted. The
 * database's walls per case below; limits, leaks and every outcome: tests/integration/listing-reveal.test.ts.
 */
const REVEALERS = ["customer", "staff_own_shop_inactive"] as const;

beforeAll(async () => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
  const w = await world();
  for (const role of REVEALERS) {
    const userId = w.principals[role]?.userId;
    if (!userId) throw new Error(`no ${role} in the matrix world`);
    const [has] = await db()
      .select({ id: customerProfiles.userId })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, userId));
    if (!has) await makeCustomerProfile(userId);
    await db()
      .update(customerProfiles)
      .set({ isAdultConfirmed: true, adultConfirmedAt: new Date() })
      .where(eq(customerProfiles.userId, userId));
  }
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const origin = (): string => new URL(env().APP_URL).origin;
const post = (listingId: string): Request =>
  new Request(`${origin()}/api/market/reveal`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/json" },
    body: JSON.stringify({ listingId }),
  });

type Answer = ActionResult<unknown> & { status: number; reason?: string; signIn?: string };

async function answer(res: Response): Promise<Answer> {
  const body = (await res.json()) as {
    data?: unknown;
    error?: { code: never; message: string; reason?: string };
    signIn?: string;
  };
  if (res.status === 200) return { ok: true, data: body.data, status: 200 };
  return {
    ok: false,
    error: body.error!,
    status: res.status,
    ...(body.error?.reason ? { reason: body.error.reason } : {}),
    ...(body.signIn ? { signIn: body.signIn } : {}),
  };
}

authzMatrix("POST /api/market/reveal", {
  allow: REVEALERS,
  allowCodes: ["NOT_FOUND"],
  run: async () => answer(await revealRoute(post(newId()))),
});

const DAY = 86_400_000;

async function liveListing(sellerId: string): Promise<string> {
  const id = newId();
  const sealed = sealField(fieldKeyring(), "+447700900123", listingPhoneContext(id));
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status: "active",
      title: "Road bike",
      description: "Steel frame, 56 cm.",
      pricePence: 12000,
      category: "sports",
      areaLabel: "Camden, NW1",
      sellerType: "private",
      contactPhoneEnc: sealed.ciphertext,
      contactPhoneKeyId: sealed.keyId,
      expiresAt: new Date(Date.now() + 30 * DAY),
    });
  return id;
}

async function customer(adult: boolean) {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  const principal = await loadPrincipal({
    userId: u.id,
    mfaVerified: false,
    sessionCreatedAt: new Date(),
  });
  return { id: u.id, run: (req: Request) => runAsPrincipal(principal, () => revealRoute(req)) };
}

it("[P5-13] W7: a sample listing's number is the review account's alone; a real listing's is refused to it", async () => {
  const w = await world();
  await sealSampleNumbers(db());
  const sample = REVIEW_LISTING_IDS[0] ?? "";
  const reviewer = (id: string) =>
    runAsPrincipal(w.principals.review_account ?? null, () => revealRoute(post(id)));
  expect(await answer(await reviewer(sample))).toMatchObject({
    ok: true,
    data: { e164: "+447700900123" },
  });
  const buyer = await customer(true);
  expect(await answer(await buyer.run(post(sample)))).toMatchObject({
    error: { code: "NOT_FOUND" },
  });
  expect(await answer(await reviewer(await liveListing(buyer.id)))).toMatchObject({
    status: 403,
    error: { code: "FORBIDDEN" },
  });
});

it("[P4-03] visitor → 401 with a sign-in link back to the listing", async () => {
  const id = await liveListing((await customer(true)).id);
  const a = await answer(await runAsPrincipal(null, () => revealRoute(post(id))));
  expect(a).toMatchObject({ status: 401, error: { code: "UNAUTHENTICATED" } });
  expect(a.signIn).toBe(`/sign-in?returnTo=${encodeURIComponent(`/market/${id}`)}`);
});

it("[P4-03] an under-18 (unconfirmed) customer → FORBIDDEN ADULT_REQUIRED; an adult → the number", async () => {
  const id = await liveListing((await customer(true)).id);
  const minor = await customer(false);
  expect(await answer(await minor.run(post(id)))).toMatchObject({
    status: 403,
    error: { code: "FORBIDDEN" },
    reason: "ADULT_REQUIRED",
  });
  const adult = await customer(true);
  expect(await answer(await adult.run(post(id)))).toMatchObject({
    ok: true,
    data: { e164: "+447700900123" },
  });
});

it("[P4-03] a blocked pair, either way → NOT_FOUND; the seller on their own listing → CONFLICT OWN", async () => {
  for (const buyerBlocks of [true, false]) {
    const [buyer, seller] = [await customer(true), await customer(true)];
    const id = await liveListing(seller.id);
    await db()
      .insert(userBlocks)
      .values(
        buyerBlocks
          ? { blockerId: buyer.id, blockedId: seller.id }
          : { blockerId: seller.id, blockedId: buyer.id },
      );
    expect(await answer(await buyer.run(post(id)))).toMatchObject({ error: { code: "NOT_FOUND" } });
    // The seller blocked nobody out of their own listing; they are refused as its owner.
    expect(await answer(await seller.run(post(id)))).toMatchObject({
      status: 409,
      error: { code: "CONFLICT" },
      reason: "OWN",
    });
  }
});

it("[P4-03] staff and admin accounts are refused before the database (an adult customer's listing)", async () => {
  const w = await world();
  const id = await liveListing((await customer(true)).id);
  for (const role of [
    "staff_own_shop",
    "owner_own_shop",
    "admin_owner",
    "admin_support",
  ] as const) {
    const res = await runAsPrincipal(w.principals[role] ?? null, () => revealRoute(post(id)));
    expect(await answer(res), role).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  }
});
