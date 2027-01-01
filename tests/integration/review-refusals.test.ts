import { eq, sql } from "drizzle-orm";
import { isValidElement, type ReactNode } from "react";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import DeleteAccountConfirmPage from "@/app/(customer)/(pages)/me/privacy/delete/page";
import { POST as revealRoute } from "@/app/api/market/reveal/route";
import { POST as ownDownload } from "@/app/api/me/data-export/route";
import { GET as receiptRoute } from "@/app/api/me/receipts/[receiptId]/pdf/route";
import { GET as cardRoute } from "@/app/api/me/share-cards/[kind]/[subject]/route";
import { deleteMyAccountAction } from "@/features/me/actions";
import { DeleteStep } from "@/features/me/DeleteAccountForm";
import { newId } from "@/lib/id";
import { REVIEW_LISTING_IDS, REVIEW_USER_ID } from "@/server/auth/review-account";
import { REVIEW_REFUSAL } from "@/server/auth/review-actions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  customerProfiles,
  dataRequests,
  listings,
  monthlyRecaps,
  outbox,
  sessions,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { runDsarExportJob } from "@/server/jobs/dsar-export-job";
import { renderReceiptJob } from "@/server/jobs/receipt-pdf-job";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { requestOwnDataExport } from "@/server/services/data-requests";
import { sealSampleNumbers } from "@/server/services/review-numbers";
import { ensureReviewAccount } from "@/server/testing/review";
import { approvedVisit } from "@/server/testing/visits";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { truncateAll } from "../support/db";
import { ensureBucket } from "../support/storage";

/** W7 step 4c (C-327, docs/plans/review-account.md): what the review account is refused, through the real entry points. */
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, getAll: () => [], has: () => false }),
}));

const HOUR = 3_600_000;
const as = (userId: string, ageMs = 0) =>
  loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date(Date.now() - ageMs) });
let customer = "";

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  customer = (await makeUser({ password: null })).id;
  await makeCustomerProfile(customer);
  for (const userId of [REVIEW_USER_ID, customer])
    await db()
      .insert(sessions)
      .values({
        id: newId(),
        userId,
        token: newId(),
        expiresAt: new Date(Date.now() + HOUR),
      });
});

/** What a deletion changes: the account's row and sessions, its requests, and every job (mail goes by one). */
const stateOf = async (userId: string) => ({
  user: await db().select().from(users).where(eq(users.id, userId)),
  sessions: (await db().select().from(sessions).where(eq(sessions.userId, userId))).length,
  requests: (await db().select().from(dataRequests).where(eq(dataRequests.userId, userId))).length,
  jobs: (
    await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(outbox)
  )[0]?.n,
});

/** The page's `DeleteStep`, its one async part (`Confirm`) rendered on the way. */
async function deleteStep(node: ReactNode): Promise<{ fresh: boolean } | null> {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = await deleteStep(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; fresh: boolean }>(node)) return null;
  if (node.type === DeleteStep) return node.props;
  if (typeof node.type === "function" && node.type.name === "Confirm")
    return deleteStep(await (node.type as (p: object) => Promise<ReactNode>)(node.props));
  return deleteStep(node.props.children);
}

describe("[P5-13] W7: Delete my account", () => {
  it("[P5-13] the review account gets the test-account note, however old its sign-in, and nothing changes", async () => {
    const before = await stateOf(REVIEW_USER_ID);
    expect(before).toMatchObject({ sessions: 1, requests: 0 });
    for (const age of [0, HOUR]) {
      const res = await runAsPrincipal(await as(REVIEW_USER_ID, age), () =>
        deleteMyAccountAction({ understood: true }),
      );
      expect(res).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN", message: REVIEW_REFUSAL },
      });
    }
    expect(await stateOf(REVIEW_USER_ID)).toEqual(before);
  });

  it("[P5-13] a customer's own deletion still starts: signed out, one request, its job queued", async () => {
    const before = await stateOf(customer);
    const res = await runAsPrincipal(await as(customer), () =>
      deleteMyAccountAction({ understood: true }),
    );
    expect(res).toMatchObject({ ok: true, data: { status: "started" } });
    const after = await stateOf(customer);
    expect(after).toMatchObject({ sessions: 0, requests: 1 });
    expect(after.jobs).toBeGreaterThan(before.jobs ?? 0);
  });

  it("[P5-13] the page: an hour after signing in the review account still gets the button, a customer signs in again", async () => {
    const fresh = async (userId: string, age: number) =>
      (await deleteStep(await runAsPrincipal(await as(userId, age), DeleteAccountConfirmPage)))
        ?.fresh;
    expect(await fresh(REVIEW_USER_ID, HOUR)).toBe(true);
    expect(await fresh(customer, HOUR)).toBe(false);
    expect(await fresh(customer, 0)).toBe(true);
  });
});

describe("[P5-13] W7: the customer routes outside the action template", () => {
  const origin = (): string => new URL(env().APP_URL).origin;
  const NUMBER = "+447700900123";
  const REFUSED = { error: { code: "FORBIDDEN", message: REVIEW_REFUSAL } };

  beforeAll(async () => {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
    await ensureBucket();
    // KI-224: another file in this process may have blocked the SVG loader the card's rendering needs.
    sharp.unblock({ operation: ["VipsForeignLoadSvgBuffer"] });
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  const call = async (userId: string, run: () => Promise<Response>): Promise<Response> =>
    runAsPrincipal(await as(userId), run);
  const reveal = (userId: string, listingId: string) =>
    call(userId, () =>
      revealRoute(
        new Request(`${origin()}/api/market/reveal`, {
          method: "POST",
          headers: { origin: origin(), "content-type": "application/json" },
          body: JSON.stringify({ listingId }),
        }),
      ),
    );
  const sealed = (listingId: string) => {
    const { ciphertext, keyId } = sealField(fieldKeyring(), NUMBER, listingPhoneContext(listingId));
    return { contactPhoneEnc: ciphertext, contactPhoneKeyId: keyId };
  };
  const receipt = (userId: string, receiptId: string) =>
    call(userId, () =>
      receiptRoute(new Request(`${origin()}/api/me/receipts/${receiptId}/pdf`), {
        params: Promise.resolve({ receiptId }),
      }),
    );
  const ownData = (userId: string, requestId: string) =>
    call(userId, () =>
      ownDownload(
        new Request(`${origin()}/api/me/data-export`, {
          method: "POST",
          headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ requestId }).toString(),
        }),
      ),
    );
  const card = (userId: string, month: string) =>
    call(userId, () =>
      cardRoute(new Request(`${origin()}/api/me/share-cards/recap/${month}`), {
        params: Promise.resolve({ kind: "recap", subject: month }),
      }),
    );

  it("[P5-13] number reveal: the review seller's is shown to the review account, a real seller's is refused; a customer gets it", async () => {
    const seller = (await makeUser({ password: null })).id;
    await makeCustomerProfile(seller);
    const real = newId();
    await db()
      .insert(listings)
      .values({
        id: real,
        sellerId: seller,
        status: "active",
        title: "Road bike",
        description: "Steel frame, 56 cm.",
        pricePence: 12_000,
        category: "sports",
        areaLabel: "Camden, NW1",
        sellerType: "private",
        ...sealed(real),
        expiresAt: new Date(Date.now() + 720 * HOUR),
      });
    const sample = REVIEW_LISTING_IDS[0] ?? "";
    // The review account is 18+ from its seed (0168); the sample's number is what the worker's refresh seals.
    await sealSampleNumbers(db());
    await db()
      .update(customerProfiles)
      .set({ isAdultConfirmed: true, adultConfirmedAt: new Date() })
      .where(eq(customerProfiles.userId, customer));

    const own = await reveal(REVIEW_USER_ID, sample);
    expect(own.status).toBe(200);
    expect(JSON.stringify(await own.json())).toContain("900123");
    const refused = await reveal(REVIEW_USER_ID, real);
    expect(refused.status).toBe(403);
    const body: unknown = await refused.json();
    expect(body).toMatchObject(REFUSED);
    expect(JSON.stringify(body)).not.toContain("900123");
    const hidden = await reveal(customer, sample);
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(await hidden.json())).not.toContain("900123");
    const served = await reveal(customer, real);
    expect(served.status).toBe(200);
    expect(JSON.stringify(await served.json())).toContain("900123");
  });

  it("[P5-13] receipt PDF: refused for the review account, a customer gets their own", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = (await makeUser()).id;
    await makeStaff(shop.id, owner, "owner");
    await makeProgramme(shop.id, 1_000);
    const { receiptId } = await approvedVisit(await makeMembership(customer, shop.id), {
      amountPence: 450,
    });
    await renderReceiptJob(
      { receiptId },
      mintShopScope({ userId: owner, shopId: shop.id, role: "owner" }),
    );
    const refused = await receipt(REVIEW_USER_ID, receiptId);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject(REFUSED);
    const served = await receipt(customer, receiptId);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
  });

  it("[P5-13] own-data download: the review account goes back with data=denied, a customer gets the zip", async () => {
    const scope = mintCustomerScope({ userId: customer });
    const { request } = await requestOwnDataExport(scope, { ip: "local" });
    await runDsarExportJob({ requestId: request.id }, scope);
    const refused = await ownData(REVIEW_USER_ID, request.id);
    expect(refused.status).toBe(303);
    expect(new URL(refused.headers.get("location") ?? "").searchParams.get("data")).toBe("denied");
    const served = await ownData(customer, request.id);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/zip");
  });

  it("[P5-13] share card: refused for the review account, a customer gets their own", async () => {
    await db().insert(monthlyRecaps).values({
      userId: customer,
      month: "2026-11",
      visits: 5,
      gold: 400,
      ingots: 1,
      favouriteShopName: "Bean There",
    });
    const refused = await card(REVIEW_USER_ID, "2026-11");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject(REFUSED);
    const served = await card(customer, "2026-11");
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
  });
});
