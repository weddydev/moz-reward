import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET as listingPhotoPreview } from "@/app/api/market/uploads/preview/route";
import { POST as issueListingUpload } from "@/app/api/market/uploads/route";
import { GET as listingUploadState } from "@/app/api/market/uploads/state/route";
import { POST as submitListingUpload } from "@/app/api/market/uploads/submit/route";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { currentPrincipal, loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles } from "@/server/db/schema";
import { env } from "@/server/env";
import { LISTING_UPLOAD_LIMITS } from "@/server/services/uploads";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { authzMatrix, type Role } from "./harness";

/**
 * P4-01 (plan §3, §7): the listing photo upload routes. A customer account only, while the marketplace is on:
 * staff and admin accounts are refused (`decideMarketCustomer`); a staff member whose membership was ended holds a
 * plain customer account again. A random upload id reaches the caller's own lookup and is NOT_FOUND; another
 * customer's id is NOT_FOUND too (tests/integration/listing-uploads.test.ts, cross-user). The issue also needs an
 * 18+-confirmed account that may sell (C-214, P4-02; tests/integration/upload-quota.test.ts): the allowed roles here
 * confirm first, so the matrix tests the policy alone.
 */

const ALLOWED: Role[] = ["customer", "staff_own_shop_inactive"];

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const origin = (): string => new URL(env().APP_URL).origin;

async function jsonResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200 || res.status === 201) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

const post = (path: string, body: unknown): Request =>
  new Request(`${origin()}${path}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const issue = () =>
  issueListingUpload(post("/api/market/uploads", { contentType: "image/jpeg", size: 1024 }));

/** The account confirms it is 18+ (C-214: a listing photo URL is a seller's), with a customer profile if it has none. */
async function confirmAdult(userId: string): Promise<void> {
  const adult = { isAdultConfirmed: true, adultConfirmedAt: new Date() };
  const done = await db()
    .update(customerProfiles)
    .set(adult)
    .where(eq(customerProfiles.userId, userId))
    .returning({ userId: customerProfiles.userId });
  if (done.length === 0) await makeCustomerProfile(userId, adult);
}

authzMatrix("POST /api/market/uploads", {
  allow: ALLOWED,
  run: async () => {
    const p = await currentPrincipal();
    if (p) await confirmAdult(p.userId);
    return jsonResult(await issue());
  },
});

authzMatrix("POST /api/market/uploads/submit", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    jsonResult(
      await submitListingUpload(post("/api/market/uploads/submit", { uploadId: newId() })),
    ),
});

authzMatrix("GET /api/market/uploads/state", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    jsonResult(
      await listingUploadState(
        new Request(`${origin()}/api/market/uploads/state?uploadId=${newId()}`, {
          headers: { origin: origin() },
        }),
      ),
    ),
});

// Step G2: the owner's streamed preview (another customer's photo is the same 404: listing-uploads.test.ts).
authzMatrix("GET /api/market/uploads/preview", {
  allow: ALLOWED,
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    jsonResult(
      await listingPhotoPreview(
        new Request(`${origin()}/api/market/uploads/preview?uploadId=${newId()}`),
      ),
    ),
});

const customerPrincipal = async () => {
  const userId = (await makeUser()).id;
  await confirmAdult(userId);
  return loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });
};

it("[P4-01] with the marketplace off, every upload route answers NOT_FOUND, before any role check", async () => {
  vi.stubEnv("FLAG_MARKETPLACE", "false");
  try {
    const p = await customerPrincipal();
    const results = await runAsPrincipal(p, async () => [
      await jsonResult(await issue()),
      await jsonResult(
        await submitListingUpload(post("/api/market/uploads/submit", { uploadId: newId() })),
      ),
    ]);
    for (const r of results) expect(r).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  } finally {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
  }
});

it(`[P4-01] a customer gets ${String(LISTING_UPLOAD_LIMITS.issue.max)} presigned URLs per 10 minutes, then is refused (fails closed)`, async () => {
  expect(LISTING_UPLOAD_LIMITS.issue).toEqual({ max: 20, windowSec: 600 });
  const p = await customerPrincipal();
  await runAsPrincipal(p, async () => {
    for (let i = 0; i < LISTING_UPLOAD_LIMITS.issue.max; i++) {
      const res = await issue();
      expect(res.status, `issue ${String(i + 1)}`).toBe(201);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      await res.body?.cancel();
    }
    expect(await jsonResult(await issue())).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED" },
    });
  });
});
