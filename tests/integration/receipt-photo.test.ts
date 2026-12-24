import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import * as photoRoute from "@/app/api/shops/[shopId]/receipts/[receiptId]/photo/route";
import { scanAwardAction } from "@/features/requests/actions";
import { newId } from "@/lib/id";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintShopScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pointRequests, receipts, shopStaff, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { runImageJob } from "@/server/jobs/images-job";
import { transaction } from "@/server/repos/_base";
import { memberQrKeys, signMemberQr } from "@/server/security/member-qr";
import { approveRequest, RECEIPT_PHOTO_UNUSABLE } from "@/server/services/approvals";
import { PHOTO_NOT_READY_RETRY_SEC, pickPhotoVariant } from "@/server/services/receipt-photo";
import { issueUpload, submitUpload } from "@/server/services/uploads";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { ensureBucket } from "../support/storage";

/**
 * C-96 (P2-05, via P1-12 and P2-02): the approve form's optional receipt photo. Only an upload id this shop's team
 * got from the pipeline is accepted, claimed by the approval in its own transaction; the photo stays in the
 * private bucket and only the shop's team can read it back through the app.
 */

beforeAll(async () => {
  await ensureBucket();
});

const photoBytes = (): Promise<Buffer> =>
  sharp({ create: { width: 600, height: 800, channels: 3, background: "#d8b25a" } })
    .jpeg()
    .toBuffer();

async function world() {
  const [shop, otherShop, customer, ownerUser, stafferUser, otherOwnerUser] = await Promise.all([
    makeShop({ status: "active" }),
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeStaff(shop.id, stafferUser.id, "staff", { perAwardLimit: 200 }),
    makeStaff(otherShop.id, otherOwnerUser.id, "owner"),
    makeProgramme(shop.id, 1_000),
  ]);
  const member = await makeMembership(customer.id, shop.id);
  const as = (userId: string) =>
    loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });
  return {
    shop,
    otherShop,
    member,
    owner: mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: stafferUser.id, shopId: shop.id, role: "staff" }),
    otherOwner: mintShopScope({
      userId: otherOwnerUser.id,
      shopId: otherShop.id,
      role: "owner",
    }),
    principals: {
      owner: await as(ownerUser.id),
      staff: await as(stafferUser.id),
      otherOwner: await as(otherOwnerUser.id),
      customer: await as(customer.id),
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

async function pendingRequest(w: World): Promise<string> {
  const [r] = await db()
    .insert(pointRequests)
    .values({
      membershipId: w.member.id,
      userId: w.member.userId,
      shopId: w.member.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 60_000),
    })
    .returning({ id: pointRequests.id });
  if (!r) throw new Error("no request");
  return r.id;
}

/** The browser's part: issue, PUT, submit. */
async function receiptUpload(scope: ShopScope): Promise<string> {
  const body = await photoBytes();
  const issued = await transaction(scope, (tx) =>
    issueUpload(
      scope,
      { shopId: scope.shopId, purpose: "receipt", contentType: "image/jpeg", size: body.length },
      tx,
    ),
  );
  const put = await fetch(issued.url, {
    method: "PUT",
    headers: issued.headers,
    body: new Uint8Array(body),
  });
  expect(put.status).toBe(200);
  expect((await submitUpload(scope, issued.uploadId)).status).toBe("submitted");
  return issued.uploadId;
}

const approve = (scope: ShopScope, requestId: string, receiptPhotoUploadId: string | null) =>
  transaction(scope, (tx) =>
    approveRequest(scope, { requestId, amountPence: 450, receiptPhotoUploadId }, tx),
  );

async function refusal(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return `${err.code}: ${err.message}`;
    throw err;
  }
  return undefined;
}

type Principal = Awaited<ReturnType<typeof loadPrincipal>>;
const getPhoto = (
  who: Principal | null,
  shopId: string,
  receiptId: string,
  accept = "image/webp,*/*",
) =>
  runAsPrincipal(who, () =>
    photoRoute.GET(
      new Request(`http://localhost:3100/api/shops/${shopId}/receipts/${receiptId}/photo`, {
        headers: { accept },
      }),
      { params: Promise.resolve({ shopId, receiptId }) },
    ),
  );
const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

const receiptRow = async (id: string) => {
  const [r] = await db().select().from(receipts).where(eq(receipts.id, id));
  return r;
};
const uploadRow = async (id: string) => {
  const [r] = await db().select().from(uploads).where(eq(uploads.id, id));
  return r;
};

/** A refused approval leaves the request waiting, no receipt, and the photo unclaimed. */
async function expectNothingWritten(w: World, requestId: string, photo: string): Promise<void> {
  const [req] = await db().select().from(pointRequests).where(eq(pointRequests.id, requestId));
  expect(req?.status).toBe("pending");
  expect(
    await db().select({ id: receipts.id }).from(receipts).where(eq(receipts.shopId, w.shop.id)),
  ).toEqual([]);
  expect((await uploadRow(photo))?.attachedAt).toBeNull();
}

describe("[P2-05] C-96 receipt photo on the approve form", () => {
  it("[P2-05] staff approve with their photo: the receipt names it, the upload is claimed, the team reads it back", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    const result = await approve(w.staff, await pendingRequest(w), photo);
    if (result.outcome !== "approved") throw new Error(result.outcome);
    expect((await receiptRow(result.receiptId))?.photoUploadId).toBe(photo);
    expect((await uploadRow(photo))?.attachedAt).toBeInstanceOf(Date);

    // Before the images job: not ready yet, with a retry hint.
    const early = await getPhoto(w.principals.owner, w.shop.id, result.receiptId);
    expect(early.status).toBe(404);
    expect(await codeOf(early)).toBe("NOT_READY");
    expect(early.headers.get("retry-after")).toBe(String(PHOTO_NOT_READY_RETRY_SEC));

    await runImageJob({ uploadId: photo }, w.staff);
    for (const who of [w.principals.owner, w.principals.staff]) {
      const res = await getPhoto(who, w.shop.id, result.receiptId);
      expect(res.status).toBe(200);
      expect(Object.fromEntries(res.headers)).toMatchObject({
        "content-type": "image/webp",
        "content-disposition": "inline",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
        "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
      });
      const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.exif).toBeUndefined();
    }
    // Receipt photos are WebP only (process.ts): a browser that prefers AVIF still gets the WebP.
    const avif = await getPhoto(
      w.principals.staff,
      w.shop.id,
      result.receiptId,
      "image/avif,image/webp",
    );
    expect(avif.headers.get("content-type")).toBe("image/webp");
  });

  it("[P2-02] a scan award through the action keeps the staff's receipt photo (C-96 on the scan path)", async () => {
    const w = await world();
    const card = await makeCustomerProfile(w.member.userId);
    const token = signMemberQr(card.memberId, Date.now(), memberQrKeys()).token;
    const photo = await receiptUpload(w.staff);
    const res = await runAsPrincipal(w.principals.staff, () =>
      scanAwardAction({
        shopId: w.shop.id,
        member: { token },
        idempotencyKey: newId(),
        amountPence: 450,
        receiptPhotoUploadId: photo,
      }),
    );
    if (!res.ok || res.data.outcome !== "approved") throw new Error(JSON.stringify(res));
    expect((await receiptRow(res.data.receiptId))?.photoUploadId).toBe(photo);
    expect((await uploadRow(photo))?.attachedAt).toBeInstanceOf(Date);
  });

  it("[P2-05] another shop's owner, a customer and a signed-out caller never get the photo", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    const result = await approve(w.staff, await pendingRequest(w), photo);
    if (result.outcome !== "approved") throw new Error(result.outcome);
    await runImageJob({ uploadId: photo }, w.staff);
    // Through its own shop id: the scope is the other shop, the receipt isn't there.
    const other = await getPhoto(w.principals.otherOwner, w.otherShop.id, result.receiptId);
    expect(other.status).toBe(404);
    // Through this shop's id: not on its team.
    expect((await getPhoto(w.principals.otherOwner, w.shop.id, result.receiptId)).status).toBe(403);
    expect((await getPhoto(w.principals.customer, w.shop.id, result.receiptId)).status).toBe(403);
    expect((await getPhoto(null, w.shop.id, result.receiptId)).status).toBe(401);
  });

  it("[P2-05] a photo is used once: a second approval naming it is refused and writes nothing", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    const first = await approve(w.staff, await pendingRequest(w), photo);
    expect(first.outcome).toBe("approved");
    const second = await pendingRequest(w);
    expect(await refusal(() => approve(w.owner, second, photo))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    const [req] = await db().select().from(pointRequests).where(eq(pointRequests.id, second));
    expect(req?.status).toBe("pending");
  });

  it("[P2-05] another shop's upload, an unknown id or a photo not yet uploaded is refused", async () => {
    const w = await world();
    const foreign = await receiptUpload(w.otherOwner);
    const requestId = await pendingRequest(w);
    expect(await refusal(() => approve(w.staff, requestId, foreign))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    expect(await refusal(() => approve(w.staff, requestId, newId()))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    // Issued but never PUT and submitted: nothing to attach.
    const issued = await transaction(w.staff, (tx) =>
      issueUpload(
        w.staff,
        { shopId: w.shop.id, purpose: "receipt", contentType: "image/jpeg", size: 10 },
        tx,
      ),
    );
    expect(await refusal(() => approve(w.staff, requestId, issued.uploadId))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    // Still decidable without a photo.
    expect((await approve(w.staff, requestId, null)).outcome).toBe("approved");
  });

  it("[P5-14] a teammate's photo is refused and the approval writes nothing; the uploader's own approval works", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    const requestId = await pendingRequest(w);
    // The owner too: an award routed to them takes a photo of their own.
    expect(await refusal(() => approve(w.owner, requestId, photo))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    await expectNothingWritten(w, requestId, photo);
    const result = await approve(w.staff, requestId, photo);
    if (result.outcome !== "approved") throw new Error(result.outcome);
    expect((await receiptRow(result.receiptId))?.photoUploadId).toBe(photo);
  });

  it("[P5-14] a photo processed 21 hours ago is refused, 19 hours is taken (the sweep deletes unused ones after 24)", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    await runImageJob({ uploadId: photo }, w.staff);
    const processedHoursAgo = (h: number) =>
      db()
        .update(uploads)
        .set({ processedAt: new Date(Date.now() - h * 60 * 60_000) })
        .where(eq(uploads.id, photo));
    const requestId = await pendingRequest(w);

    await processedHoursAgo(21);
    expect(await refusal(() => approve(w.staff, requestId, photo))).toBe(
      `VALIDATION: ${RECEIPT_PHOTO_UNUSABLE}`,
    );
    await expectNothingWritten(w, requestId, photo);

    await processedHoursAgo(19);
    const result = await approve(w.staff, requestId, photo);
    if (result.outcome !== "approved") throw new Error(result.outcome);
    expect((await receiptRow(result.receiptId))?.photoUploadId).toBe(photo);
    expect(await uploadRow(photo)).toMatchObject({ status: "ready" });
  }, 30_000);

  it("[P2-05] an award routed to the owner keeps no photo (the owner may add their own when deciding)", async () => {
    const w = await world();
    const photo = await receiptUpload(w.staff);
    const requestId = await pendingRequest(w);
    // A visit earns 100 gold (café template); a 50-gold limit sends it to the owner.
    await db()
      .update(shopStaff)
      .set({ perAwardLimit: 50 })
      .where(and(eq(shopStaff.shopId, w.shop.id), eq(shopStaff.userId, w.staff.userId)));
    const routed = await approve(w.staff, requestId, photo);
    expect(routed.outcome).toBe("awaiting_owner");
    expect((await uploadRow(photo))?.attachedAt).toBeNull();
  });

  it("[P2-05] a receipt without a photo, or a malformed id, answers 404", async () => {
    const w = await world();
    const result = await approve(w.owner, await pendingRequest(w), null);
    if (result.outcome !== "approved") throw new Error(result.outcome);
    expect((await receiptRow(result.receiptId))?.photoUploadId).toBeNull();
    expect((await getPhoto(w.principals.owner, w.shop.id, result.receiptId)).status).toBe(404);
    expect((await getPhoto(w.principals.owner, w.shop.id, "not-a-uuid")).status).toBe(404);
  });
});

describe("[P3-07] C-96 the photo variant the route serves", () => {
  const photo = (variants: UploadVariant[] | null) => ({
    id: newId(),
    shopId: newId(),
    purpose: "receipt" as const,
    variants,
  });
  const v = (p: { id: string; shopId: string }, format: "avif" | "webp", width: number) => ({
    format,
    width,
    height: width,
    key: `${variantPrefixOf({ ...p, purpose: "receipt" })}${String(width)}.${format}`,
  });

  it("[P3-07] the largest variant in the best format the browser takes; AVIF only when it says so", () => {
    const p = photo(null);
    const variants = [v(p, "webp", 400), v(p, "webp", 800), v(p, "avif", 400), v(p, "avif", 800)];
    const withVariants = { ...p, variants };
    expect(pickPhotoVariant(withVariants, "image/avif,image/webp,*/*")).toEqual({
      key: variants[3]?.key,
      type: "image/avif",
    });
    expect(pickPhotoVariant(withVariants, "image/webp,*/*")).toEqual({
      key: variants[1]?.key,
      type: "image/webp",
    });
    // No Accept header: the safe default, WebP.
    expect(pickPhotoVariant(withVariants, null)).toEqual({
      key: variants[1]?.key,
      type: "image/webp",
    });
  });

  it("[P3-07] nothing to serve: no variants, only AVIF for a browser without it, or keys outside this upload's prefix", () => {
    const p = photo(null);
    expect(pickPhotoVariant(p, "image/avif")).toBeNull();
    expect(pickPhotoVariant({ ...p, variants: [v(p, "avif", 800)] }, "image/webp")).toBeNull();
    // A stored key that points at another upload (or another shop) is never followed.
    const other = photo(null);
    const foreign = [v(other, "webp", 800), { ...v(p, "webp", 400), key: "public/logo.webp" }];
    expect(pickPhotoVariant({ ...p, variants: foreign }, "image/webp")).toBeNull();
  });
});
