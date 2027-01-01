import { randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { variantPrefixOf } from "@/lib/uploads";
import { accountSignInBlock } from "@/server/auth/account-state";
import { storeStepUpGrant } from "@/server/auth/step-up";
import {
  type AdminScope,
  authScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accountBlocks,
  adminInvites,
  accountRecoveries,
  accounts,
  auditLogs,
  customerProfiles,
  dataRequests,
  erasureNotices,
  failedJobs,
  feedback,
  feedbackReplies,
  ledgerEntries,
  memberNotes,
  memberships,
  notifications,
  offerClaims,
  outbox,
  phoneReveals,
  pointRequests,
  privateOffers,
  privateOfferTargets,
  receipts,
  redemptionCodes,
  rewards,
  savedOffers,
  sessions,
  pushSubscriptions,
  pushDeliveries,
  marketingPushLedger,
  notificationPreferences,
  notificationCategoryConsents,
  shopStaff,
  staffInvites,
  twoFactors,
  uploads,
  users,
  verifications,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { dsarFileKey, runDsarExportJob, sendDsarReadyMail } from "@/server/jobs/dsar-export-job";
import { runCustomerEraseJob, sendDeletionConfirmedMail } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { eraseCustomerRow } from "@/server/repos/erasure";
import { readOwnFeedback } from "@/server/repos/feedback";
import { lockOwnAccount } from "@/server/repos/memberships";
import { acceptInviteRow } from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import {
  ADMIN_CUSTOMER_MESSAGES,
  blockCustomer,
  readAdminCustomerDetail,
  unblockCustomer,
} from "@/server/services/admin-customers";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { ERASURE_MESSAGES, eraseCustomerNow } from "@/server/services/erasure";
import { sendFeedback } from "@/server/services/feedback";
import { CLAIM_MESSAGES, claimOffer, showClaimCode } from "@/server/services/offer-claims";
import { ACCOUNT_ERASED, requestPoints } from "@/server/services/point-requests";
import { createRedemptionCode, REDEEM_MESSAGES } from "@/server/services/redemptions";
import {
  fakeEmail,
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
  setShopStatus,
} from "@/server/testing/factories";
import { approvedVisit, storeStubReceiptPdfs } from "@/server/testing/visits";
import { latestEmailTo } from "../support/mailpit";

/**
 * P2-13 step E (PRODUCT §17, COMPLIANCE §2; plan docs/phases/P2-13-plan.md §6; drizzle/0074): the one erasure
 * routine. An admin owner's "Erase now" (an open deletion request, a step-up bound to the account, the member ID
 * typed) queues `exports:customer-erase`; the job runs the `customer_erase` definer in one transaction. Afterwards
 * no table holds the person's email, phone, name or phone blind index; ledger, audit and per-shop totals are
 * unchanged; live codes are voided and open requests, exports and recoveries cancelled; the last owner of an open
 * shop is refused (C-122); the erased profile gives no card (C-104), no sign-in and a fresh join (C-57).
 */
const IP = "203.0.113.31";

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** Letters only, so the name passes any name rule and can't collide with digits elsewhere. */
const tag = (): string =>
  newId()
    .replace(/-/g, "")
    .slice(-10)
    .replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)] ?? "x");
const randomDigits = (n: number): string =>
  Array.from(randomBytes(n), (b) => String(b % 10)).join("");

async function deletionRequest(userId: string): Promise<string> {
  const support = await admin("support");
  const opened = await openCustomerDataRequest(support, { userId, kind: "deletion", ip: IP });
  return opened.request.id;
}

/** The owner's "Erase now" with a fresh step-up grant bound to the account. */
async function eraseNow(owner: AdminScope, userId: string, typed: string, grant = true) {
  const sessionId = `sess-${newId()}`;
  if (grant) {
    await storeStepUpGrant({
      sessionId,
      userId: owner.userId,
      customerId: userId,
      purpose: "customer-erase",
    });
  }
  return eraseCustomerNow(owner, { userId, memberId: typed, sessionId, ip: IP });
}

/** A plain customer with a profile and one membership. */
async function plainCustomer() {
  const user = await makeUser({ password: null, name: `Kit ${tag()}` });
  const profile = await makeCustomerProfile(user.id, { fullName: user.name });
  const shop = await makeShop();
  const member = await makeMembership(user.id, shop.id);
  return { user, profile, shop, member };
}

/**
 * A customer with something in every place the person can appear: profile (phone, birthday, 13+), sign-in rows,
 * a visit (ledger, receipt + PDF + photo), an open request and a rejected one with a shop note, a live redeem
 * code, a shop note and a phone reveal, an ended block, a notice, an open recovery, a ready DSAR export with its
 * emailed link, a co-owner seat, an open staff invite to their address, and job rows that name the address.
 */
async function everything() {
  const name = `Zelda Quill${tag()}`;
  const email = fakeEmail(`zelda${tag()}`).toLowerCase();
  const local = randomDigits(8);
  const phone = `+4474${local}`;
  const national = `074${local}`;
  const recoveryEmail = fakeEmail(`zelda-new${tag()}`).toLowerCase();

  const user = await makeUser({ name, email });
  const profile = await makeCustomerProfile(user.id, {
    fullName: name,
    birthdayDay: 17,
    birthdayMonth: 9,
    isAdultConfirmed: true,
    adultConfirmedAt: new Date(),
    ageDeclaredAt: new Date(),
    soundOn: true,
  });
  await setCustomerPhone(user.id, phone);
  const [sealed] = await db()
    .select({ phoneHash: customerProfiles.phoneHash })
    .from(customerProfiles)
    .where(eq(customerProfiles.userId, user.id));
  const phoneHash = sealed?.phoneHash ?? "";

  const shop = await makeShop({ name: "Erase Test Café" });
  const owner = await makeUser({ name: "Olive Owner" });
  const staffer = await makeUser({ name: "Sid Staffer" });
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  const member = await makeMembership(user.id, shop.id);
  const visit = await approvedVisit(member, { amountPence: 450, items: ["Latte"] });
  // C-200: a bookmarked offer (P3-05's saved_offers): their own preference, deleted on erasure.
  const savedOfferId = await makeOffer(shop.id, { title: "Two-for-one flat white" });
  await db().insert(savedOffers).values({ userId: user.id, offerId: savedOfferId });
  // C-204: a claim of a live offer with its live claim code (P3-06), and a private offer sent to them alone.
  const claimedOfferId = await makeOffer(shop.id, { title: "Free cookie with any coffee" });
  const customer = mintCustomerScope({ userId: user.id });
  const claim = await transaction(customer, (tx) => claimOffer(customer, claimedOfferId, tx));
  const privateOfferId = await makeOffer(shop.id, {
    title: "Just for you: a free muffin",
    audience: "private",
    bannerUploadId: null,
  });
  await db()
    .insert(privateOfferTargets)
    .values({ offerId: privateOfferId, shopId: shop.id, membershipId: member.id });
  await db()
    .insert(privateOffers)
    .values({ offerId: privateOfferId, membershipId: member.id, shopId: shop.id });
  // P3-01: private feedback whose note names them; the note goes, the rating stays with the shop.
  const feedbackId = newId();
  await db()
    .insert(feedback)
    .values({
      id: feedbackId,
      shopId: shop.id,
      membershipId: member.id,
      stars: 2,
      chips: [{ id: "long-wait", label: "Long wait" }],
      note: `Long wait. Write to me at ${user.email}`,
      idempotencyKey: newId(),
    });
  // P3-03: the shop's reply names them too.
  await db()
    .insert(feedbackReplies)
    .values({
      feedbackId,
      shopId: shop.id,
      body: `We have written to ${user.email}`,
      repliedBy: staffer.id,
    });
  await storeStubReceiptPdfs(shop.id);

  // A receipt photo (ready, attached) with its stored file.
  const uploadId = newId();
  const prefix = variantPrefixOf({ shopId: shop.id, id: uploadId, purpose: "receipt" });
  const photoKey = `${prefix}w800.webp`;
  await privateStorage.put(photoKey, Buffer.from("photo"), "image/webp");
  await db()
    .insert(uploads)
    .values({
      id: uploadId,
      shopId: shop.id,
      requestedBy: staffer.id,
      purpose: "receipt",
      contentType: "image/jpeg",
      size: 5,
      status: "ready",
      expiresAt: new Date(Date.now() + 600_000),
      etag: "etag",
      submittedAt: new Date(),
      processedAt: new Date(),
      attachedAt: new Date(),
      variants: [{ format: "webp", width: 800, height: 600, key: photoKey }],
    });
  await db()
    .update(receipts)
    .set({ photoUploadId: uploadId })
    .where(eq(receipts.id, visit.receiptId));

  // An open request and a rejected one whose shop note names them.
  const [open] = await db()
    .insert(pointRequests)
    .values({
      membershipId: member.id,
      userId: user.id,
      shopId: shop.id,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 60_000),
    })
    .returning({ id: pointRequests.id });
  await db()
    .insert(pointRequests)
    .values({
      membershipId: member.id,
      userId: user.id,
      shopId: shop.id,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 3_600_000),
      status: "rejected",
      decidedAt: new Date(),
      decidedBy: owner.id,
      rejectReason: "other",
      rejectNote: `${name} came in twice`,
    });

  // A ready reward with a live redeem code.
  const [reward] = await db()
    .insert(rewards)
    .values({
      membershipId: member.id,
      shopId: shop.id,
      kind: "main",
      label: "Free coffee",
      ingotNumber: 1,
      rewardsVersion: 1,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    })
    .returning({ id: rewards.id });
  const codeId = newId();
  await db().execute(sql`
    INSERT INTO redemption_codes (id, shop_id, membership_id, reward_id, code_hash, status, created_at, expires_at)
    VALUES (${codeId}::uuid, ${shop.id}::uuid, ${member.id}::uuid, ${reward?.id ?? ""}::uuid,
            ${randomBytes(32).toString("hex")}, 'live', now(), now() + interval '15 minutes')`);

  // The shop's note about them and a reveal of their number.
  await db()
    .insert(memberNotes)
    .values({
      shopId: shop.id,
      memberUserId: user.id,
      body: `${name} likes oat milk`,
      updatedBy: staffer.id,
    });
  await db()
    .insert(phoneReveals)
    .values({ id: newId(), shopId: shop.id, memberUserId: user.id, revealedBy: staffer.id });

  // An ended block whose reasons name them [9].
  const support = await admin("support");
  await blockCustomer(support, { userId: user.id, reason: `${name} shouted at staff`, ip: IP });
  await unblockCustomer(support, { userId: user.id, reason: `${name} apologised to us`, ip: IP });

  // Sign-in rows: a session, a pending sign-in link for the address, an authenticator, a passkey.
  await db()
    .insert(sessions)
    .values({
      id: newId(),
      token: randomBytes(24).toString("hex"),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ipAddress: "203.0.113.77",
      userAgent: "Test",
    });
  await db()
    .insert(verifications)
    .values({
      id: newId(),
      identifier: randomBytes(16).toString("hex"),
      value: JSON.stringify({ email, name, attempt: 0 }),
      expiresAt: new Date(Date.now() + 600_000),
    });
  await db()
    .insert(twoFactors)
    .values({ id: newId(), userId: user.id, secret: "s", backupCodes: "b", verified: true });
  await db().execute(sql`
    INSERT INTO passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
    VALUES (${newId()}::uuid, ${`${name}'s phone`}, 'pk', ${user.id}::uuid, ${randomBytes(8).toString("hex")}, 0,
            'singleDevice', false)`);

  // Their own notice.
  await db()
    .insert(notifications)
    .values({
      id: newId(),
      userId: user.id,
      shopId: shop.id,
      type: "request_expired",
      category: "transactional",
      payload: { shopId: shop.id },
    });

  // An open recovery to a new address (written as the definer would: the guard wants the opener's scope).
  const recoveryId = newId();
  await db().transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_guard`);
    await tx.insert(accountRecoveries).values({
      id: recoveryId,
      userId: user.id,
      newEmail: recoveryEmail,
      newEmailKey: randomBytes(16).toString("base64url").slice(0, 22),
      newEmailMasked: `z***@${recoveryEmail.split("@")[1] ?? ""}`,
      openedBy: support.userId,
    });
    await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_guard`);
  });

  // A ready DSAR export whose link was mailed.
  const exported = await openCustomerDataRequest(support, {
    userId: user.id,
    kind: "export",
    ip: IP,
  });
  const exportId = exported.request.id;
  expect(await runDsarExportJob({ requestId: exportId }, support)).toMatchObject({
    requestId: exportId,
  });
  expect(await sendDsarReadyMail(exportId)).toEqual({ sent: true });
  const exportKey = dsarFileKey({ userId: user.id, id: exportId });

  // A co-owner seat in a second shop that keeps another owner.
  const shop2 = await makeShop({ name: "Second Shop" });
  const otherOwner = await makeUser({ name: "Other Owner" });
  await makeStaff(shop2.id, otherOwner.id, "owner");
  await makeStaff(shop2.id, user.id, "owner");

  // An open staff invite to their address from a third shop.
  const shop3 = await makeShop({ name: "Third Shop" });
  const inviteId = newId();
  await db()
    .insert(staffInvites)
    .values({
      id: inviteId,
      shopId: shop3.id,
      email,
      role: "staff",
      perAwardLimit: 100,
      tokenHash: randomBytes(32).toString("base64url").slice(0, 43),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      invitedBy: otherOwner.id,
    });

  // Job rows that name the address (never written by the app: payloads are ids; a second line of defence).
  await db()
    .insert(outbox)
    .values({
      id: newId(),
      queue: "email",
      jobName: "legacy",
      payload: { to: email },
      scopeKind: "system",
      dispatchedAt: new Date(),
      completedAt: new Date(),
    });
  await db()
    .insert(failedJobs)
    .values({
      id: newId(),
      queue: "email",
      jobName: "legacy",
      jobId: newId(),
      payload: { to: email },
      error: `could not send to ${email}`,
      attempts: 3,
      failedAt: new Date(),
    });

  // P3-07 (MUST 7, 16), added last: joining a team above revokes the user's sessions (0006), and with them any
  // subscription. A push subscription on a live session, a delivery and a cap row, and a category turned off
  // (with its consent record, which stays: pseudonymous like marketing consents).
  const pushEndpoint = `https://fcm.googleapis.com/fcm/send/zelda-device${tag()}`;
  const [pushSession] = await db()
    .insert(sessions)
    .values({
      userId: user.id,
      token: `push_${newId()}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning({ id: sessions.id });
  const [pushSub] = await db()
    .insert(pushSubscriptions)
    .values({
      userId: user.id,
      sessionId: pushSession?.id ?? "",
      endpoint: pushEndpoint,
      p256dh: `B${"a".repeat(86)}`,
      auth: "b".repeat(22),
    })
    .returning({ id: pushSubscriptions.id });
  const pushNotificationId = newId();
  await db()
    .insert(pushDeliveries)
    .values({
      notificationId: pushNotificationId,
      subscriptionId: pushSub?.id ?? "",
      userId: user.id,
    });
  await db()
    .insert(marketingPushLedger)
    .values({ userId: user.id, notificationId: pushNotificationId, shopId: shop.id });
  await db().transaction(async (tx) => {
    await tx.insert(notificationPreferences).values({ userId: user.id, rewards: false });
    await tx.insert(notificationCategoryConsents).values({
      userId: user.id,
      category: "rewards",
      enabled: false,
      wordingVersion: "2026-12-05",
      wordingHash: "c".repeat(64),
      actorId: user.id,
    });
  });

  return {
    user,
    profile,
    name,
    email,
    phone,
    national,
    phoneHash,
    recoveryEmail,
    shop,
    shop2,
    owner,
    otherOwner,
    member,
    visit,
    openRequestId: open?.id ?? "",
    codeId,
    recoveryId,
    exportId,
    exportKey,
    uploadId,
    photoKey,
    inviteId,
    savedOfferId,
    claim,
    privateOfferId,
    pushEndpoint,
  };
}

/** Every text-like column of every base table and partition (spatial_ref_sys aside). */
async function textColumns(): Promise<{ table: string; column: string }[]> {
  const rows = await db().execute<{ table: string; column: string }>(sql`
    SELECT c.table_name AS table, c.column_name AS column
      FROM information_schema.columns c
      JOIN pg_class k ON k.relname = c.table_name AND k.relkind = 'r'
      JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = 'public'
     WHERE c.table_schema = 'public' AND c.table_name <> 'spatial_ref_sys'
       AND c.udt_name IN ('text', 'varchar', 'bpchar', 'json', 'jsonb', '_text', 'citext')
     ORDER BY 1, 2`);
  return [...rows];
}

/** The places any needle appears: `table.column` for each hit. */
async function piiHits(needles: readonly string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const { table, column } of await textColumns()) {
    for (const needle of needles) {
      const rows = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}
             WHERE ${sql.identifier(column)}::text ILIKE ${`%${needle}%`}`,
      );
      if (([...rows][0]?.n ?? 0) > 0) hits.push(`${table}.${column} ∋ ${needle}`);
    }
  }
  return hits;
}

const ledgerOf = (membershipIds: string[]) =>
  db()
    .select()
    .from(ledgerEntries)
    .where(inArray(ledgerEntries.membershipId, membershipIds))
    .orderBy(ledgerEntries.id);

const shopTotals = async (shopIds: string[]) => [
  ...(await db().execute<{ shop_id: string; n: number; points: string }>(sql`
      SELECT shop_id, count(*)::int AS n, coalesce(sum(points), 0)::text AS points FROM ledger_entries
       WHERE shop_id IN (${sql.join(
         shopIds.map((s) => sql`${s}::uuid`),
         sql`, `,
       )}) GROUP BY shop_id ORDER BY shop_id`)),
];

const auditOf = (userId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(sql`${auditLogs.entityId} = ${userId} OR ${auditLogs.actorId} = ${userId}::uuid`)
    .orderBy(auditLogs.at, auditLogs.id);

describe("[P2-13] erasure: the one routine", () => {
  it("leaves no PII in any table (after the confirmation mail), keeps ledger, audit and totals, and voids or cancels what was live", async () => {
    const w = await everything();
    const ledgerBefore = await ledgerOf([w.member.id]);
    expect(ledgerBefore.length).toBeGreaterThan(0);
    const totalsBefore = await shopTotals([w.shop.id]);
    const auditBefore = await auditOf(w.user.id);
    const membershipsBefore = await db()
      .select()
      .from(memberships)
      .where(eq(memberships.userId, w.user.id));
    const receiptsBefore = await db()
      .select({ id: receipts.id, data: receipts.data, pdfKey: receipts.pdfKey })
      .from(receipts)
      .where(eq(receipts.membershipId, w.member.id));

    // Before: every needle is somewhere (the scan can see them).
    const needles = [
      w.email,
      w.name,
      w.phone,
      w.national,
      w.phoneHash,
      w.recoveryEmail,
      w.pushEndpoint,
    ];
    const before = await piiHits(needles);
    for (const n of [w.email, w.name, w.phoneHash, w.recoveryEmail, w.pushEndpoint])
      expect(
        before.some((h) => h.endsWith(`∋ ${n}`)),
        n,
      ).toBe(true);

    // Deletion requested twice: one request, the same due date.
    const first = await deletionRequest(w.user.id);
    const support = await admin("support");
    const again = await openCustomerDataRequest(support, {
      userId: w.user.id,
      kind: "deletion",
      ip: IP,
    });
    expect(again.status).toBe("already-open");
    expect(again.request.id).toBe(first);

    const owner = await admin("owner");
    // As admin shows it ("A3W-ZBV", P5-14), in either case.
    const shown = `${w.profile.memberId.slice(0, 3)}-${w.profile.memberId.slice(3)}`;
    expect(await eraseNow(owner, w.user.id, shown.toLowerCase())).toEqual({
      queued: true,
      requestId: first,
    });
    const queued = await db()
      .select()
      .from(outbox)
      .where(and(eq(outbox.queue, "exports"), eq(outbox.jobName, "customer-erase")));
    expect(queued.some((o) => JSON.stringify(o.payload).includes(first))).toBe(true);

    const result = await runCustomerEraseJob({ requestId: first }, owner);
    expect(result).toMatchObject({ requestId: first, erased: true, files: 2 });
    expect("counts" in result && result.counts).toMatchObject({
      codes: 2, // the reward's code and the claim's (C-204)
      requests: 1,
      exports: 0,
      recoveries: 1,
      teams: 1,
      notes: 1,
      notices: 3, // the approval, the export-ready notice and the seeded one
      invites: 1,
      photos: 1,
      redactedJobs: 2,
      savedOffers: 1,
      privateOffers: 1,
      feedbackNotes: 1,
      feedbackReplies: 1,
    });
    // A retry (the job ran twice) changes nothing and still cleans files.
    expect(await runCustomerEraseJob({ requestId: first }, owner)).toEqual({
      requestId: first,
      already: true,
      files: 0,
    });

    // The confirmation goes once, to the old address; then the address is forgotten.
    expect(await sendDeletionConfirmedMail(first)).toEqual({ sent: true });
    expect((await latestEmailTo(w.email, { subject: "has been deleted" })).subject).toBe(
      "Your Moz Rewards account has been deleted",
    );
    expect(await sendDeletionConfirmedMail(first)).toEqual({ sent: false });
    expect(
      await db().select().from(erasureNotices).where(eq(erasureNotices.requestId, first)),
    ).toEqual([]);

    // The scan: nothing left anywhere.
    expect(await piiHits(needles)).toEqual([]);
    // P3-07 (MUST 7, 16): no subscription, delivery, cap row or preferences row is left; the consent record stays.
    for (const t of [
      pushSubscriptions,
      pushDeliveries,
      marketingPushLedger,
      notificationPreferences,
    ] as const)
      expect(await db().select().from(t).where(eq(t.userId, w.user.id)), "push rows").toEqual([]);
    expect(
      await db()
        .select({ enabled: notificationCategoryConsents.enabled })
        .from(notificationCategoryConsents)
        .where(eq(notificationCategoryConsents.userId, w.user.id)),
    ).toEqual([{ enabled: false }]);
    // C-200: their saved offers are gone; the shop's offer itself stays.
    expect(await db().select().from(savedOffers).where(eq(savedOffers.userId, w.user.id))).toEqual(
      [],
    );
    expect(
      (await db().execute(sql`SELECT 1 FROM offers WHERE id = ${w.savedOfferId}::uuid`)).length,
    ).toBe(1);
    // C-204: the claim stays (the offer's stock and limit count it; pseudonymous, like the ledger) and its live
    // code is voided (C-71's rule, as on leaving); the private offers they received go; the shop's own record of
    // whom it sent one to (the target, a membership id) stays with its offer.
    expect(
      await db()
        .select({ id: offerClaims.id, confirmedAt: offerClaims.confirmedAt })
        .from(offerClaims)
        .where(eq(offerClaims.membershipId, w.member.id)),
    ).toEqual([{ id: w.claim.claimId, confirmedAt: null }]);
    expect(
      await db()
        .select({ status: redemptionCodes.status, voidReason: redemptionCodes.voidReason })
        .from(redemptionCodes)
        .where(eq(redemptionCodes.id, w.claim.codeId)),
    ).toEqual([{ status: "voided", voidReason: "erased" }]);
    expect(
      await db().select().from(privateOffers).where(eq(privateOffers.membershipId, w.member.id)),
    ).toEqual([]);
    expect(
      await db()
        .select({ offerId: privateOfferTargets.offerId })
        .from(privateOfferTargets)
        .where(eq(privateOfferTargets.membershipId, w.member.id)),
    ).toEqual([{ offerId: w.privateOfferId }]);

    // P3-01: the feedback's note is redacted; its rating, chips and date stay (COMPLIANCE §2.7).
    expect(
      await db()
        .select({ stars: feedback.stars, chips: feedback.chips, note: feedback.note })
        .from(feedback)
        .where(eq(feedback.membershipId, w.member.id)),
    ).toEqual([{ stars: 2, chips: [{ id: "long-wait", label: "Long wait" }], note: null }]);
    // P3-03: the shop's reply stays as a reply, without its words.
    expect(
      await db()
        .select({ body: feedbackReplies.body })
        .from(feedbackReplies)
        .where(eq(feedbackReplies.shopId, w.shop.id)),
    ).toEqual([{ body: null }]);
    const [own] = await readOwnFeedback(mintCustomerScope({ userId: w.user.id }), w.shop.id);
    expect(own).toMatchObject({ note: null, reply: null });

    // The account and profile: anonymised in place.
    const [u] = await db().select().from(users).where(eq(users.id, w.user.id));
    expect(u).toMatchObject({
      name: "Former member",
      email: `erased+${w.user.id}@erased.invalid`,
      emailVerified: false,
      image: null,
      twoFactorEnabled: false,
    });
    expect(u?.erasedAt).toBeInstanceOf(Date);
    const [p] = await db()
      .select()
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, w.user.id));
    expect(p).toMatchObject({
      fullName: "Former member",
      memberId: w.profile.memberId,
      phoneEnc: null,
      phoneKeyId: null,
      phoneHash: null,
      birthdayDay: null,
      birthdayMonth: null,
      isAdultConfirmed: false,
      adultConfirmedAt: null,
      ageDeclaredAt: null,
      soundOn: null,
    });
    expect(p?.erasedAt).toBeInstanceOf(Date);

    // Ledger, totals, memberships, receipts and the audit trail: untouched (same ids, same rows).
    expect(await ledgerOf([w.member.id])).toEqual(ledgerBefore);
    expect(await shopTotals([w.shop.id])).toEqual(totalsBefore);
    expect(await db().select().from(memberships).where(eq(memberships.userId, w.user.id))).toEqual(
      membershipsBefore,
    );
    expect(
      await db()
        .select({ id: receipts.id, data: receipts.data, pdfKey: receipts.pdfKey })
        .from(receipts)
        .where(eq(receipts.membershipId, w.member.id)),
    ).toEqual(receiptsBefore);
    const auditAfter = await auditOf(w.user.id);
    for (const row of auditBefore) expect(auditAfter).toContainEqual(row);
    expect(auditAfter.map((a) => a.action)).toContain("customer.erase");

    // Live and open things: voided or cancelled.
    const [code] = await db()
      .select()
      .from(redemptionCodes)
      .where(eq(redemptionCodes.id, w.codeId));
    expect(code).toMatchObject({ status: "voided", voidReason: "erased" });
    const [req] = await db()
      .select()
      .from(pointRequests)
      .where(eq(pointRequests.id, w.openRequestId));
    expect(req?.status).toBe("cancelled");
    const [rec] = await db()
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.id, w.recoveryId));
    expect(rec).toMatchObject({
      status: "cancelled",
      cancelSource: "erasure",
      newEmail: null,
      newEmailMasked: "erased",
    });
    expect(await db().select().from(dataRequests).where(eq(dataRequests.id, first))).toEqual([
      expect.objectContaining({ status: "completed", kind: "deletion" }),
    ]);

    // [11] The ready export's file is gone, its link with it.
    expect(await privateStorage.get(w.exportKey)).toBeNull();
    const [exp] = await db().select().from(dataRequests).where(eq(dataRequests.id, w.exportId));
    expect(exp).toMatchObject({ fileKey: null, linkTokenHash: null });
    // Receipt photo: file deleted, upload discarded.
    expect(await privateStorage.get(w.photoKey)).toBeNull();
    const [up] = await db().select().from(uploads).where(eq(uploads.id, w.uploadId));
    expect(up).toMatchObject({ status: "discarded", reason: "erased" });

    // Sign-in rows, notes, notices: gone. Reveals stay, holding ids only (C-115). Block reasons nulled [9].
    for (const t of [accounts, twoFactors, sessions] as const) {
      expect(await db().select().from(t).where(eq(t.userId, w.user.id))).toEqual([]);
    }
    expect(
      await db().execute(sql`SELECT 1 FROM passkeys WHERE user_id = ${w.user.id}::uuid`),
    ).toHaveLength(0);
    expect(
      await db().select().from(memberNotes).where(eq(memberNotes.memberUserId, w.user.id)),
    ).toEqual([]);
    expect(
      await db().select().from(notifications).where(eq(notifications.userId, w.user.id)),
    ).toEqual([]);
    expect(
      await db().select().from(phoneReveals).where(eq(phoneReveals.memberUserId, w.user.id)),
    ).toHaveLength(1);
    const blocks = await db()
      .select()
      .from(accountBlocks)
      .where(eq(accountBlocks.userId, w.user.id));
    expect(blocks).toEqual([expect.objectContaining({ reason: null, unblockReason: null })]);

    // Teams: the co-owner seat is gone and the shop keeps its other owner; the invite is revoked and scrubbed.
    expect(
      await db()
        .select()
        .from(shopStaff)
        .where(and(eq(shopStaff.shopId, w.shop2.id), eq(shopStaff.active, true))),
    ).toEqual([expect.objectContaining({ userId: w.otherOwner.id, role: "owner" })]);
    const [invite] = await db().select().from(staffInvites).where(eq(staffInvites.id, w.inviteId));
    expect(invite?.email).toBe(`erased+${w.inviteId}@erased.invalid`);
    expect(invite?.revokedAt).toBeInstanceOf(Date);

    // C-104: the shop's queue gets no card for them ("Former member").
    const shopScope = mintShopScope({ userId: w.owner.id, shopId: w.shop.id, role: "owner" });
    const cards = await withScope(shopScope, (q) =>
      q.execute(sql`SELECT * FROM public.shop_member_cards(ARRAY[${w.user.id}::uuid])`),
    );
    expect([...cards]).toEqual([]);

    // C-57: the erased account never gets a session again, and no account holds the old address, so signing in
    // with it makes a new account with no profile: the next join asks for name, phone and the 13+ declaration.
    expect(await accountSignInBlock(w.user.id)).toBe("erased");
    expect(await db().select().from(users).where(eq(users.email, w.email))).toEqual([]);
  });

  it("[11] an export still pending at erasure is cancelled; its job then writes no file", async () => {
    const c = await plainCustomer();
    const support = await admin("support");
    const exp = await openCustomerDataRequest(support, {
      userId: c.user.id,
      kind: "export",
      ip: IP,
    });
    const del = await deletionRequest(c.user.id);
    const owner = await admin("owner");
    await eraseNow(owner, c.user.id, c.profile.memberId);
    expect(await runCustomerEraseJob({ requestId: del }, owner)).toMatchObject({ erased: true });
    const [row] = await db().select().from(dataRequests).where(eq(dataRequests.id, exp.request.id));
    expect(row?.status).toBe("cancelled");
    expect(await runDsarExportJob({ requestId: exp.request.id }, support)).toMatchObject({
      skipped: "not-pending",
    });
    expect(
      await privateStorage.get(dsarFileKey({ userId: c.user.id, id: exp.request.id })),
    ).toBeNull();
  });

  it("[4] sign-in codes and job rows are matched by the whole address: a look-alike address's rows stay (review LOW 3)", async () => {
    const c = await plainCustomer();
    const email = c.user.email.toLowerCase();
    // Their own address in the forms a payload or an error carries it; and two addresses that merely contain it.
    const own = [`{"email":"${email}","attempt":0}`, `550 <${email.toUpperCase()}> rejected`];
    const lookalikes = [`a${email}`, `${email}.au`];
    // Sign-in codes: [0] holds their address, [1] and [2] the look-alikes.
    const codeValues = [own[0] ?? "", ...lookalikes.map((a) => JSON.stringify({ email: a }))];
    const codeIds = codeValues.map(() => newId());
    await db()
      .insert(verifications)
      .values(
        codeValues.map((value, i) => ({
          id: codeIds[i] ?? "",
          identifier: randomBytes(16).toString("hex"),
          value,
          expiresAt: new Date(Date.now() + 600_000),
        })),
      );
    const jobFor = (to: string, error: string) => ({
      queue: "email",
      jobName: "legacy",
      jobId: newId(),
      payload: { to },
      error,
      attempts: 3,
      failedAt: new Date(),
    });
    const dead = await db()
      .insert(failedJobs)
      .values([
        jobFor("someone-else@example.test", own[1] ?? ""),
        ...lookalikes.map((a) => jobFor(a, `550 <${a}> rejected; sent to ${a}.`)),
        // After a control character: payload::text prints it as a JSON escape ("\n") (security review MEDIUM 1).
        { ...jobFor("someone-else@example.test", "x"), payload: { note: `call me\n${email}` } },
      ])
      .returning({ id: failedJobs.id });
    const sent = await db()
      .insert(outbox)
      .values(
        [email, ...lookalikes].map((to) => ({
          queue: "email",
          jobName: "legacy",
          payload: { to },
          scopeKind: "system",
          dispatchedAt: new Date(),
          completedAt: new Date(),
        })),
      )
      .returning({ id: outbox.id });

    const del = await deletionRequest(c.user.id);
    const owner = await admin("owner");
    await eraseNow(owner, c.user.id, c.profile.memberId);
    expect(await runCustomerEraseJob({ requestId: del }, owner)).toMatchObject({ erased: true });

    const codesLeft = (
      await db()
        .select({ id: verifications.id })
        .from(verifications)
        .where(inArray(verifications.id, codeIds))
    ).map((r) => r.id);
    expect(codesLeft.sort()).toEqual(codeIds.slice(1).sort());
    const deadRows = await db()
      .select({ id: failedJobs.id, payload: failedJobs.payload, error: failedJobs.error })
      .from(failedJobs)
      .where(
        inArray(
          failedJobs.id,
          dead.map((r) => r.id),
        ),
      );
    const deadById = new Map(deadRows.map((r) => [r.id, r]));
    expect(deadById.get(dead[0]?.id ?? "")).toMatchObject({
      payload: { redacted: "erasure" },
      error: "[redacted]",
    });
    for (const [i, a] of lookalikes.entries()) {
      expect(deadById.get(dead[i + 1]?.id ?? "")).toMatchObject({ payload: { to: a } });
    }
    expect(deadById.get(dead[3]?.id ?? "")).toMatchObject({ payload: { redacted: "erasure" } });
    const sentRows = await db()
      .select({ id: outbox.id, payload: outbox.payload })
      .from(outbox)
      .where(
        inArray(
          outbox.id,
          sent.map((r) => r.id),
        ),
      );
    const sentById = new Map(sentRows.map((r) => [r.id, r.payload]));
    expect(sentById.get(sent[0]?.id ?? "")).toEqual({ redacted: "erasure" });
    for (const [i, a] of lookalikes.entries()) {
      expect(sentById.get(sent[i + 1]?.id ?? "")).toEqual({ to: a });
    }
  });
});

describe("[P2-13] erasure: who may erase, and what is refused", () => {
  it("admin owner only, with an open deletion request, the member ID typed and the step-up; refusals queue nothing", async () => {
    const c = await plainCustomer();
    const owner = await admin("owner");
    // No deletion request yet.
    expect((await appError(() => eraseNow(owner, c.user.id, c.profile.memberId))).message).toBe(
      ERASURE_MESSAGES.noRequest,
    );
    const requestId = await deletionRequest(c.user.id);
    for (const role of ["support", "moderator", "finance"] as const) {
      const other = await admin(role);
      expect((await appError(() => eraseNow(other, c.user.id, c.profile.memberId))).code).toBe(
        "FORBIDDEN",
      );
    }
    expect(await appError(() => eraseNow(owner, c.user.id, "ZZZZZZ"))).toMatchObject({
      code: "VALIDATION",
      message: ERASURE_MESSAGES.memberId,
    });
    expect((await appError(() => eraseNow(owner, c.user.id, c.profile.memberId, false))).code).toBe(
      "MFA_REQUIRED",
    );
    const queued = await db()
      .select()
      .from(outbox)
      .where(and(eq(outbox.queue, "exports"), eq(outbox.jobName, "customer-erase")));
    expect(queued.some((o) => JSON.stringify(o.payload).includes(requestId))).toBe(false);
    // A job queued under any other scope does nothing.
    const support = await admin("support");
    expect(await runCustomerEraseJob({ requestId }, support)).toEqual({
      requestId,
      failed: "scope_mismatch",
    });
    const [u] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(u?.erasedAt).toBeNull();
  });

  it("C-122: the only active owner of an open shop is refused; a closed shop's last owner is erased and that seat stays", async () => {
    const c = await plainCustomer();
    const mine = await makeShop({ name: "Only Mine" });
    await makeStaff(mine.id, c.user.id, "owner");
    await deletionRequest(c.user.id);
    const owner = await admin("owner");
    const refused = await appError(() => eraseNow(owner, c.user.id, c.profile.memberId));
    expect(refused).toMatchObject({ code: "CONFLICT", message: ERASURE_MESSAGES.soleOwner });

    await setShopStatus(mine.id, "closed");
    const { requestId } = await eraseNow(owner, c.user.id, c.profile.memberId);
    expect(await runCustomerEraseJob({ requestId }, owner)).toMatchObject({ erased: true });
    expect(await db().select().from(shopStaff).where(eq(shopStaff.shopId, mine.id))).toEqual([
      expect.objectContaining({ userId: c.user.id, role: "owner", active: true }),
    ]);
  });

  it("[P5-06] a receipt keeps the approving team member's initials after that person is erased (COMPLIANCE §2.7)", async () => {
    const approver = await plainCustomer();
    const shop = await makeShop({ status: "active" });
    await Promise.all([
      makeStaff(shop.id, approver.user.id, "owner"),
      makeProgramme(shop.id, 1_000),
    ]);
    const buyer = await makeUser();
    await makeCustomerProfile(buyer.id);
    const visit = await approvedVisit(await makeMembership(buyer.id, shop.id), {
      amountPence: 300,
      items: ["Tea"],
    });
    const readInitials = async () =>
      (
        await db()
          .select({ data: receipts.data })
          .from(receipts)
          .where(eq(receipts.id, visit.receiptId))
      )[0]?.data.staffInitials;
    const before = await readInitials();
    expect(before).toMatch(/^[A-Z]{1,3}$/);

    await setShopStatus(shop.id, "closed");
    await deletionRequest(approver.user.id);
    const owner = await admin("owner");
    const { requestId } = await eraseNow(owner, approver.user.id, approver.profile.memberId);
    expect(await runCustomerEraseJob({ requestId }, owner)).toMatchObject({ erased: true });
    const [u] = await db().select().from(users).where(eq(users.id, approver.user.id));
    expect(u?.erasedAt).not.toBeNull();
    expect(await readInitials()).toBe(before);
  });

  it("[12] the job decides again: an owner whose co-owner left after the queueing is refused, nothing changes", async () => {
    const c = await plainCustomer();
    const shared = await makeShop({ name: "Shared" });
    const partner = await makeUser();
    await makeStaff(shared.id, c.user.id, "owner");
    const partnerSeat = await makeStaff(shared.id, partner.id, "owner");
    await deletionRequest(c.user.id);
    const owner = await admin("owner");
    const { requestId } = await eraseNow(owner, c.user.id, c.profile.memberId);
    await db().delete(shopStaff).where(eq(shopStaff.id, partnerSeat.id));

    expect(await runCustomerEraseJob({ requestId }, owner)).toEqual({
      requestId,
      refused: "sole_owner",
    });
    const [u] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(u?.erasedAt).toBeNull();
    const [r] = await db().select().from(dataRequests).where(eq(dataRequests.id, requestId));
    expect(r?.status).toBe("pending");
    expect(
      await db().select().from(erasureNotices).where(eq(erasureNotices.requestId, requestId)),
    ).toEqual([]);
    expect((await auditOf(c.user.id)).map((a) => a.action)).toContain("customer.erase_refused");
  });

  it("an admin account is refused; an erased account is refused politely", async () => {
    const owner = await admin("owner");
    const other = await admin("support");
    expect((await appError(() => eraseNow(owner, other.userId, "x"))).code).toBe("CONFLICT");

    const c = await plainCustomer();
    const requestId = await deletionRequest(c.user.id);
    await eraseNow(owner, c.user.id, c.profile.memberId);
    await runCustomerEraseJob({ requestId }, owner);
    expect((await appError(() => eraseNow(owner, c.user.id, c.profile.memberId))).code).toBe(
      "CONFLICT",
    );
  });

  it("C-57: the profile guard lets only the erasure clear the 13+ declaration, and an erased profile stays erased", async () => {
    const c = await plainCustomer();
    await db()
      .update(customerProfiles)
      .set({ ageDeclaredAt: new Date() })
      .where(eq(customerProfiles.userId, c.user.id));
    // Clearing the declaration without erasing: refused for every role.
    await expect(
      db()
        .update(customerProfiles)
        .set({ ageDeclaredAt: null })
        .where(eq(customerProfiles.userId, c.user.id)),
    ).rejects.toThrow();
    const requestId = await deletionRequest(c.user.id);
    const owner = await admin("owner");
    await eraseNow(owner, c.user.id, c.profile.memberId);
    await runCustomerEraseJob({ requestId }, owner);
    await expect(
      db()
        .update(customerProfiles)
        .set({ erasedAt: null })
        .where(eq(customerProfiles.userId, c.user.id)),
    ).rejects.toThrow();
  });

  it("C-135: a blocked or erasure-pending account can't accept a staff invite", async () => {
    const auth = authScope("test: staff invite accept");
    const shop = await makeShop();
    const inviter = await makeUser();
    await makeStaff(shop.id, inviter.id, "owner");

    async function inviteFor(email: string): Promise<string> {
      const tokenHash = randomBytes(32).toString("base64url").slice(0, 43);
      await db()
        .insert(staffInvites)
        .values({
          id: newId(),
          shopId: shop.id,
          email,
          role: "staff",
          perAwardLimit: 100,
          tokenHash,
          expiresAt: new Date(Date.now() + 86_400_000),
          invitedBy: inviter.id,
        });
      return tokenHash;
    }
    async function withTotp() {
      const c = await plainCustomer();
      await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, c.user.id));
      await db()
        .insert(twoFactors)
        .values({ id: newId(), userId: c.user.id, secret: "s", backupCodes: "b", verified: true });
      return c;
    }
    const accept = (tokenHash: string, userId: string) =>
      transaction(auth, (tx) =>
        acceptInviteRow(
          auth,
          { tokenHash, userId, sessionId: newId(), mfa: true, staffId: newId() },
          tx,
        ),
      );

    const pending = await withTotp();
    await deletionRequest(pending.user.id);
    expect((await accept(await inviteFor(pending.user.email), pending.user.id)).status).toBe(
      "wrong_account",
    );

    const blocked = await withTotp();
    const support = await admin("support");
    await blockCustomer(support, {
      userId: blocked.user.id,
      reason: "Repeated abuse of staff",
      ip: IP,
    });
    expect((await accept(await inviteFor(blocked.user.email), blocked.user.id)).status).toBe(
      "wrong_account",
    );

    const fine = await withTotp();
    expect((await accept(await inviteFor(fine.user.email), fine.user.id)).status).toBe("accepted");
  });

  it("an unknown or malformed account is not found; the admin page shows an erased account as a Former member with no PII", async () => {
    const owner = await admin("owner");
    expect((await appError(() => eraseNow(owner, newId(), "ABCDEF"))).code).toBe("NOT_FOUND");
    expect((await appError(() => eraseNow(owner, "not-a-uuid", "ABCDEF"))).code).toBe("NOT_FOUND");

    const c = await plainCustomer();
    const support = await admin("support");
    // A phone the keys can't open shows as unavailable, never as an error.
    await db()
      .update(customerProfiles)
      .set({ phoneEnc: "v1.garbage", phoneKeyId: "k1", phoneHash: "x".repeat(43) })
      .where(eq(customerProfiles.userId, c.user.id));
    expect((await readAdminCustomerDetail(support, c.user.id))?.maskedPhone).toBe("Unavailable");

    await blockCustomer(support, {
      userId: c.user.id,
      reason: "Abusive messages to staff",
      ip: IP,
    });
    const requestId = await deletionRequest(c.user.id);
    await eraseNow(owner, c.user.id, c.profile.memberId);
    await runCustomerEraseJob({ requestId }, owner);
    const detail = await readAdminCustomerDetail(support, c.user.id);
    expect(detail).toMatchObject({
      state: "erased",
      name: "Former member",
      email: null,
      memberId: null,
      maskedPhone: null,
      birthdayMonth: null,
    });
    expect(detail?.blocks).toEqual([
      expect.objectContaining({ reason: null, unblockReason: null }),
    ]);
    expect(
      await appError(() =>
        unblockCustomer(support, { userId: c.user.id, reason: "Erased since then", ip: IP }),
      ),
    ).toMatchObject({ code: "CONFLICT", message: ADMIN_CUSTOMER_MESSAGES.erased });
    expect(
      (
        await appError(() =>
          unblockCustomer(support, { userId: newId(), reason: "Nobody by that id", ip: IP }),
        )
      ).code,
    ).toBe("NOT_FOUND");
  });

  it("[P2-C close] admin invites to the erased address: the open one is revoked, both lose the address", async () => {
    const { user, profile } = await plainCustomer();
    const inviter = await admin("owner");
    const [open] = await db()
      .insert(adminInvites)
      .values({
        id: newId(),
        email: user.email.toLowerCase(),
        role: "support",
        tokenHash: inviteTokenHash(newId()),
        expiresAt: new Date(Date.now() + 3_600_000),
        invitedBy: inviter.userId,
      })
      .returning({ id: adminInvites.id });
    const [expired] = await db()
      .insert(adminInvites)
      .values({
        id: newId(),
        email: user.email.toLowerCase(),
        role: "finance",
        tokenHash: inviteTokenHash(newId()),
        expiresAt: new Date(Date.now() - 3_600_000),
        invitedBy: inviter.userId,
        revokedAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: adminInvites.id });
    const requestId = await deletionRequest(user.id);
    const owner = await admin("owner");
    await eraseNow(owner, user.id, profile.memberId);
    const result = await runCustomerEraseJob({ requestId }, owner);
    expect("counts" in result && result.counts).toMatchObject({ adminInvites: 2 });

    const rows = await db()
      .select()
      .from(adminInvites)
      .where(inArray(adminInvites.id, [open?.id ?? "", expired?.id ?? ""]));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.email).toBe(`erased+${row.id}@erased.invalid`);
      expect(row.revokedAt).toBeInstanceOf(Date);
      expect(row.acceptedAt).toBeNull();
    }
    const stillNamed = await db()
      .select({ id: adminInvites.id })
      .from(adminInvites)
      .where(sql`lower(${adminInvites.email}) = ${user.email.toLowerCase()}`);
    expect(stillNamed).toEqual([]);
  });

  it("an account that never joined a shop (no member ID) is confirmed by typing its email address", async () => {
    const user = await makeUser({ password: null });
    const requestId = await deletionRequest(user.id);
    const owner = await admin("owner");
    // The refusal names the field the dialog shows for this account: the email address (design review D6).
    expect(await appError(() => eraseNow(owner, user.id, "ABCDEF"))).toMatchObject({
      code: "VALIDATION",
      message: ERASURE_MESSAGES.email,
    });
    expect(await eraseNow(owner, user.id, ` ${user.email.toUpperCase()} `)).toEqual({
      queued: true,
      requestId,
    });
    expect(await runCustomerEraseJob({ requestId }, owner)).toMatchObject({ erased: true });
  });
});

/*
 * P2-16 step K (F1 verdict "Erasure race"; migration 0113): a points request or a feedback note sent in the same
 * instant as the erasure. Both take KEY SHARE on the member's users row first (`lock_own_account`,
 * `lock_feedback_account`), before the membership lock; erasure takes that row FOR UPDATE. Lock order users →
 * memberships on both sides, so one waits for the other and nothing deadlocks. (The note and a shop's reply with
 * erasure first: feedback-inbox.test.ts.)
 */

/** A member of an active shop with a programme: name and address unique to this test, so the scan can find them. */
async function racingMember() {
  const shop = await makeShop({ status: "active" });
  await makeProgramme(shop.id);
  const user = await makeUser({ password: null, name: `Rae ${tag()}` });
  await makeCustomerProfile(user.id, { fullName: user.name });
  const member = await makeMembership(user.id, shop.id);
  return { user, shop, member, scope: mintCustomerScope({ userId: user.id }) };
}
type RacingMember = Awaited<ReturnType<typeof racingMember>>;

const askFor = (r: RacingMember, tx: Parameters<typeof requestPoints>[2]) =>
  requestPoints(
    r.scope,
    { shopId: r.shop.id, idempotencyKey: newId(), clientRequestedAt: null },
    tx,
  );

const noteFrom = (r: RacingMember, tx: Parameters<typeof sendFeedback>[2], note: string) =>
  sendFeedback(
    r.scope,
    {
      shopId: r.shop.id,
      stars: 2,
      chips: [],
      note,
      aiUsed: false,
      receiptId: null,
      idempotencyKey: newId(),
    },
    tx,
  );

/** Waits until `n` backends of this database wait on a lock (2 s at most). */
async function lockWaiters(n: number): Promise<number> {
  let seen = 0;
  for (let i = 0; i < 200; i += 1) {
    const rows = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    seen = [...rows][0]?.n ?? 0;
    if (seen >= n) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  return seen;
}

describe("[P2-16] erasure and a points request or a note at the same moment", () => {
  it("[P2-16] erasure first: the request waits for it, then is refused, and no request is written", async () => {
    const r = await racingMember();
    const requestId = await deletionRequest(r.user.id);
    const system = systemScope("test: erasure held before a request");
    let release = () => {};
    const gate = new Promise<void>((res) => (release = res));
    let started = () => {};
    const ready = new Promise<void>((res) => (started = res));
    // The erasure job's transaction, held open after customer_erase (users row locked FOR UPDATE).
    const erasing = transaction(system, async (tx) => {
      const out = await eraseCustomerRow(system, tx, requestId);
      started();
      await gate;
      return out;
    });
    await ready;
    const asking = appError(() => transaction(r.scope, (tx) => askFor(r, tx)));
    expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
    release();
    expect(await erasing).toMatchObject({ outcome: "erased" });
    expect(await asking).toMatchObject({ code: "CONFLICT", message: ACCOUNT_ERASED });
    expect(
      await db().select().from(pointRequests).where(eq(pointRequests.userId, r.user.id)),
    ).toEqual([]);
  });

  it("[P2-16] the request and a note first: erasure waits for their commit, then cancels and empties them, and no PII is left", async () => {
    const r = await racingMember();
    const requestId = await deletionRequest(r.user.id);
    let release = () => {};
    const gate = new Promise<void>((res) => (release = res));
    let locked = () => {};
    const ready = new Promise<void>((res) => (locked = res));
    // The member's request and note, held open after their writes (users KEY SHARE, membership FOR UPDATE).
    const writing = transaction(r.scope, async (tx) => {
      const asked = await askFor(r, tx);
      await noteFrom(r, tx, `${r.user.name} here: the coffee was cold`);
      locked();
      await gate;
      return asked;
    });
    await ready;
    const system = systemScope("test: erasure after a held request and note");
    const erasing = transaction(system, (tx) => eraseCustomerRow(system, tx, requestId));
    expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
    release();
    expect(await writing).toMatchObject({ outcome: "created", status: "pending" });
    expect(await erasing).toMatchObject({
      outcome: "erased",
      counts: { requests: 1, feedbackNotes: 1 },
    });
    expect(
      await db()
        .select({ status: pointRequests.status })
        .from(pointRequests)
        .where(eq(pointRequests.userId, r.user.id)),
    ).toEqual([{ status: "cancelled" }]);
    expect(
      await db()
        .select({ note: feedback.note })
        .from(feedback)
        .where(eq(feedback.membershipId, r.member.id)),
    ).toEqual([{ note: null }]);
    expect(await sendDeletionConfirmedMail(requestId)).toEqual({ sent: true });
    expect(await piiHits([r.user.email, r.user.name])).toEqual([]);
  });

  it("[P2-16] lock_own_account: the signed-in customer's own row only; open → true and requests go through, erased → false and refused", async () => {
    const r = await racingMember();
    expect(await transaction(r.scope, (tx) => lockOwnAccount(r.scope, tx))).toBe(true);
    expect(await transaction(r.scope, (tx) => askFor(r, tx))).toMatchObject({
      outcome: "created",
    });
    const owner = await makeUser();
    await makeStaff(r.shop.id, owner.id, "owner");
    const others = [
      mintShopScope({ userId: owner.id, shopId: r.shop.id, role: "owner" }),
      await admin("owner"),
      systemScope("test: lock_own_account as the worker"),
    ];
    // Shop and admin scopes (moz_app) are refused by the definer; the worker has no EXECUTE at all.
    for (const scope of others)
      await expect(
        withScope(scope, (q) => q.execute(sql`SELECT public.lock_own_account() AS open`)),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, r.user.id));
    expect(await transaction(r.scope, (tx) => lockOwnAccount(r.scope, tx))).toBe(false);
    expect(await appError(() => transaction(r.scope, (tx) => askFor(r, tx)))).toMatchObject({
      code: "CONFLICT",
      message: ACCOUNT_ERASED,
    });
  });
});

/*
 * P2-16 T (FOLLOWUPS "erasure race", from K): a redeem code, an offer claim (also a private offer's Accept) or a
 * claim's "Show code" made in the same instant as the erasure. Each takes `lock_own_account` (users KEY SHARE)
 * before the membership lock, as a points request does, so either the erasure ends first and the write is refused,
 * or the write commits first and the erasure waits, then voids the new code as `erased`.
 */
type CodeWrite = {
  name: string;
  message: string;
  /** Runs before the race (outside it): what the write needs, e.g. a reward or an existing claim. */
  prepare: (
    r: RacingMember,
  ) => Promise<(tx: Parameters<typeof requestPoints>[2]) => Promise<{ codeId: string }>>;
};

const CODE_WRITES: CodeWrite[] = [
  {
    name: "a redeem code",
    message: REDEEM_MESSAGES.erased,
    prepare: async (r) => {
      const [reward] = await db()
        .insert(rewards)
        .values({
          membershipId: r.member.id,
          shopId: r.shop.id,
          kind: "main",
          label: "Free flat white",
          ingotNumber: 1,
          rewardsVersion: 1,
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning({ id: rewards.id });
      return (tx) => createRedemptionCode(r.scope, reward!.id, tx);
    },
  },
  {
    name: "an offer claim",
    message: CLAIM_MESSAGES.erased,
    prepare: async (r) => {
      const offerId = await makeOffer(r.shop.id, { title: "Free cookie with any coffee" });
      return (tx) => claimOffer(r.scope, offerId, tx);
    },
  },
  {
    name: "a claim's new code",
    message: CLAIM_MESSAGES.erased,
    prepare: async (r) => {
      const offerId = await makeOffer(r.shop.id, { title: "Half-price muffin" });
      const { claimId } = await transaction(r.scope, (tx) => claimOffer(r.scope, offerId, tx));
      return (tx) => showClaimCode(r.scope, claimId, tx);
    },
  },
];

const liveCodes = (membershipId: string) =>
  db()
    .select({ id: redemptionCodes.id })
    .from(redemptionCodes)
    .where(and(eq(redemptionCodes.membershipId, membershipId), eq(redemptionCodes.status, "live")));

describe("[P2-16] erasure and a new redeem or claim code at the same moment", () => {
  for (const write of CODE_WRITES) {
    it(`[P2-16] erasure first: ${write.name} waits for it, then is refused, and no live code is left`, async () => {
      const r = await racingMember();
      const act = await write.prepare(r);
      const requestId = await deletionRequest(r.user.id);
      const system = systemScope("test: erasure held before a code");
      let release = () => {};
      const gate = new Promise<void>((res) => (release = res));
      let started = () => {};
      const ready = new Promise<void>((res) => (started = res));
      const erasing = transaction(system, async (tx) => {
        const out = await eraseCustomerRow(system, tx, requestId);
        started();
        await gate;
        return out;
      });
      await ready;
      const writing = appError(() => transaction(r.scope, (tx) => act(tx)));
      expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
      release();
      expect(await erasing).toMatchObject({ outcome: "erased" });
      expect(await writing).toMatchObject({ code: "CONFLICT", message: write.message });
      expect(await liveCodes(r.member.id)).toEqual([]);
    });

    it(`[P2-16] ${write.name} first: erasure waits for its commit, then voids the code as erased`, async () => {
      const r = await racingMember();
      const act = await write.prepare(r);
      const requestId = await deletionRequest(r.user.id);
      let release = () => {};
      const gate = new Promise<void>((res) => (release = res));
      let locked = () => {};
      const ready = new Promise<void>((res) => (locked = res));
      const writing = transaction(r.scope, async (tx) => {
        const out = await act(tx);
        locked();
        await gate;
        return out;
      });
      await ready;
      const system = systemScope("test: erasure after a held code");
      const erasing = transaction(system, (tx) => eraseCustomerRow(system, tx, requestId));
      expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
      release();
      const { codeId } = await writing;
      expect(await erasing).toMatchObject({ outcome: "erased" });
      expect(
        await db()
          .select({ status: redemptionCodes.status, voidReason: redemptionCodes.voidReason })
          .from(redemptionCodes)
          .where(eq(redemptionCodes.id, codeId)),
      ).toEqual([{ status: "voided", voidReason: "erased" }]);
      expect(await liveCodes(r.member.id)).toEqual([]);
    });
  }
});
