import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { POST as linkDownload } from "@/app/api/data-export/route";
import { POST as ownDownload } from "@/app/api/me/data-export/route";
import { dataRequestDueAt } from "@/lib/customer-admin";
import { bannedColumn, DSAR_FILE_DAYS } from "@/lib/dsar";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  type AdminScope,
  type CustomerScope,
  mintAdminScope,
  mintCustomerScope,
  publicScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  dataRequests,
  feedback,
  feedbackReplies,
  fraudFlags,
  memberNotes,
  notifications,
  outbox,
  phoneReveals,
  privateOfferFlags,
  privateOffers,
  privateOfferTargets,
  savedOffers,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import {
  dsarFileKey,
  runDsarExportJob,
  sendDsarReadyMail,
  sweepDsarExports,
} from "@/server/jobs/dsar-export-job";
import { transaction, withScope } from "@/server/repos/_base";
import { takeDsarDownload } from "@/server/repos/data-requests";
import { DSAR_EXCLUDED, DSAR_SOURCES } from "@/server/repos/dsar";
import {
  openCustomerDataRequest,
  requestOwnDataExport,
  SELF_EXPORTS_PER_30_DAYS,
} from "@/server/services/data-requests";
import { readMeNotices } from "@/server/services/me-notices";
import { claimOffer } from "@/server/services/offer-claims";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";
import { approvedVisit, storeStubReceiptPdfs } from "@/server/testing/visits";
import { chunkedBody } from "../support/chunked-body";
import { latestEmailTo } from "../support/mailpit";

/**
 * P2-13 step C (PRODUCT §17, COMPLIANCE §2.7; plan docs/phases/P2-13-plan.md §5; drizzle/0072): a customer's data
 * export covers every table (or names why not), never carries a secret column or another person's identity, is
 * downloadable only by its owner or the emailed link (5 times, 7 days), and an erasure wins any race with it.
 */
const IP = "203.0.113.9";
const DENIED = "42501";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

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

const emails = new Map<string, string>();
const emailOf = (c: CustomerScope): string => emails.get(c.userId) ?? "";

async function customer(): Promise<CustomerScope> {
  const user = await makeUser({ password: null });
  await makeCustomerProfile(user.id, { fullName: "Priya Patel" });
  emails.set(user.id, user.email);
  return mintCustomerScope({ userId: user.id });
}

/**
 * A customer with something in most categories: a visit (request, ledger, receipt with its PDF), a shop note and
 * a phone reveal by staff, an open and a closed fraud flag, a notice; plus the staff member's identity to look for.
 */
async function richCustomer() {
  const c = await customer();
  await setCustomerPhone(c.userId, "+447400123456");
  const shop = await makeShop({ name: "Brew & Bloom Café" });
  const owner = await makeUser({ name: "Olive Owner" });
  const staffer = await makeUser({ name: "Sid Staffer" });
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  const member = await makeMembership(c.userId, shop.id);
  const visit = await approvedVisit(member, { amountPence: 450, items: ["Latte"] });
  await storeStubReceiptPdfs(shop.id);
  await db().insert(memberNotes).values({
    shopId: shop.id,
    memberUserId: c.userId,
    body: "Likes oat milk",
    updatedBy: staffer.id,
  });
  await db()
    .insert(phoneReveals)
    .values({ id: newId(), shopId: shop.id, memberUserId: c.userId, revealedBy: staffer.id });
  const flagDetails = {
    shopId: shop.id,
    requestId: newId(),
    membershipId: member.id,
    staffUserId: staffer.id,
    signal: "ip+ua",
    matches: 2,
  };
  await db()
    .insert(fraudFlags)
    .values([
      {
        rule: "award.same_device",
        entity: "receipt",
        entityId: visit.receiptId,
        details: flagDetails,
        status: "dismissed",
      },
      {
        rule: "award.open_rule",
        entity: "receipt",
        entityId: visit.receiptId,
        details: flagDetails,
        status: "open",
      },
    ]);
  await db()
    .insert(notifications)
    .values({
      id: newId(),
      userId: c.userId,
      shopId: shop.id,
      type: "request_expired",
      category: "transactional",
      payload: { shopId: shop.id },
    });
  // A bookmarked offer (P3-05's saved_offers, carried to P2-13).
  const offerId = await makeOffer(shop.id, { title: "Two-for-one flat white" });
  await db().insert(savedOffers).values({ userId: c.userId, offerId });
  // C-204 (P3-06): their claim of an offer, and a private offer sent to them; another member's claim and private
  // offer at the same shop must not appear.
  const claimed = await makeOffer(shop.id, { title: "Free cookie with any coffee" });
  await transaction(c, (tx) => claimOffer(c, claimed, tx));
  const mine = await makeOffer(shop.id, {
    title: "Just for you: a free muffin",
    audience: "private",
    bannerUploadId: null,
  });
  const theirs = await makeOffer(shop.id, {
    title: "Somebody else's private treat",
    audience: "private",
    bannerUploadId: null,
  });
  const other = await customer();
  const otherMember = await makeMembership(other.userId, shop.id);
  await transaction(other, (tx) => claimOffer(other, offerId, tx));
  await db()
    .insert(privateOfferTargets)
    .values([
      { offerId: mine, shopId: shop.id, membershipId: member.id },
      { offerId: theirs, shopId: shop.id, membershipId: otherMember.id },
    ]);
  await db()
    .insert(privateOffers)
    .values([
      { offerId: mine, membershipId: member.id, shopId: shop.id },
      { offerId: theirs, membershipId: otherMember.id, shopId: shop.id },
    ]);
  // P3-01: their private feedback and the flag on the private offer that followed it; another member's stay out.
  await db()
    .insert(feedback)
    .values([
      {
        shopId: shop.id,
        membershipId: member.id,
        stars: 2,
        chips: [{ id: "long-wait", label: "Long wait" }],
        note: "Waited twenty minutes.",
        aiUsed: true,
        receiptId: visit.receiptId,
        idempotencyKey: newId(),
      },
      {
        shopId: shop.id,
        membershipId: otherMember.id,
        stars: 5,
        note: "Somebody else's private note",
        idempotencyKey: newId(),
      },
    ]);
  // P3-03: the shop's reply to it.
  const [own] = await db()
    .select({ id: feedback.id })
    .from(feedback)
    .where(eq(feedback.membershipId, member.id));
  await db()
    .insert(feedbackReplies)
    .values({ feedbackId: own!.id, shopId: shop.id, body: "Sorry.", repliedBy: staffer.id });
  await db()
    .insert(privateOfferFlags)
    .values({ offerId: mine, membershipId: member.id, shopId: shop.id });
  return { c, shop, owner, staffer, member, visit, other };
}

async function exportFor(scope: AdminScope | CustomerScope, userId: string) {
  const opened =
    scope.kind === "admin"
      ? await openCustomerDataRequest(scope, { userId, kind: "export", ip: IP })
      : await requestOwnDataExport(scope, { ip: IP });
  const requestId = opened.request.id;
  const result = await runDsarExportJob({ requestId }, scope);
  return { requestId, result };
}

async function zipOf(userId: string, requestId: string): Promise<Record<string, Uint8Array>> {
  const got = await privateStorage.get(dsarFileKey({ userId, id: requestId }));
  if (!got) throw new Error("no export file");
  return unzipSync(new Uint8Array(got.body));
}

const requestRow = async (id: string) =>
  (await db().select().from(dataRequests).where(eq(dataRequests.id, id)))[0];

describe("[P2-13] DSAR export coverage (schema-driven)", () => {
  it("every base table is in a source or excluded with a reason, never both, and no entry names a missing table", async () => {
    const rows = await db().execute<{ name: string }>(sql`
      SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition`);
    const tables = new Set([...rows].map((r) => r.name));
    const covered = new Set(DSAR_SOURCES.flatMap((s) => s.tables));
    const excluded = new Set(Object.keys(DSAR_EXCLUDED));
    const missing = [...tables].filter((t) => !covered.has(t) && !excluded.has(t));
    expect(missing, "tables neither exported nor excluded").toEqual([]);
    expect(
      [...covered].filter((t) => excluded.has(t)),
      "both exported and excluded",
    ).toEqual([]);
    expect(
      [...covered, ...excluded].filter((t) => !tables.has(t)),
      "entries for tables that don't exist",
    ).toEqual([]);
    for (const [table, reason] of Object.entries(DSAR_EXCLUDED))
      expect(reason.length, table).toBeGreaterThan(10);
  });

  it("no source's columns are on the ban list, and category names are unique file names", () => {
    for (const s of DSAR_SOURCES) {
      expect(s.columns.filter(bannedColumn), s.category).toEqual([]);
      expect(s.category).toMatch(/^[a-z_]{3,40}$/);
    }
    const names = DSAR_SOURCES.map((s) => s.category);
    expect(new Set(names).size).toBe(names.length);
  });

  /**
   * P5-01 step C (plan §3 [8]): every category PRODUCT §17 and COMPLIANCE §2.7 promise (plus the later phases'
   * additions) maps to the export's own files, so a promised category can't silently go missing. Receipt PDFs,
   * receipt photos and listing photos travel as files next to their CSVs (the job test above checks those). Data
   * complaints join the map with their table (step E, C-314).
   */
  it("[P5-01] every promised category maps to a source", () => {
    const PROMISED: Record<string, readonly string[]> = {
      profile: ["profile"],
      memberships: ["memberships"],
      "consents and opt-in history": ["consents", "notification_categories"],
      ledger: ["ledger"],
      "requests (incl. a reject's reason and the shop's note)": ["requests"],
      "receipts (incl. their PDFs)": ["receipts", "receipt_photos"],
      rewards: ["rewards"],
      redemptions: ["redemptions"],
      claims: ["offer_claims"],
      feedback: ["feedback"],
      "marketplace listings": ["marketplace_listings", "marketplace_seller"],
      "reveal logs": ["marketplace_reveals", "marketplace_reveals_of_my_listings"],
      "game sessions": ["game", "game_sessions"],
      notifications: ["notifications", "expiry_notices"],
      "notification preferences": ["notification_categories"],
      "devices / push subscriptions": ["devices", "push_devices", "device_signals"],
      "fraud flags (where lawful)": ["fraud_checks"],
      "notes about the customer": ["shop_notes"],
      "moderation records": [
        "moderation_reports_made",
        "moderation_actions",
        "marketplace_strikes",
        "marketplace_suspension",
        "removed_listings",
      ],
      "referrals and invite codes": ["referrals", "invite_codes"],
      "saved offers": ["saved_offers"],
      "monthly recaps": ["monthly_recaps"],
      "age refusals": ["age_check"],
      "data requests": ["data_requests"],
      "data protection complaints": ["complaints"],
    };
    const names = new Set(DSAR_SOURCES.map((s) => s.category));
    const gaps = Object.entries(PROMISED).flatMap(([promise, categories]) =>
      categories.filter((c) => !names.has(c)).map((c) => `${promise} → ${c}`),
    );
    expect(gaps, "promised categories without a source").toEqual([]);
    // Each source with rows from a promised table is in the export's file list too.
    const promisedTables = new Set(
      DSAR_SOURCES.filter((s) => Object.values(PROMISED).flat().includes(s.category)).flatMap(
        (s) => s.tables,
      ),
    );
    for (const table of ["marketing_consents", "sessions", "push_subscriptions", "ledger_entries"])
      expect(promisedTables.has(table), table).toBe(true);
  });
});

describe("[P2-13] opening data requests", () => {
  it("admin owner and support open one per kind; asking again returns it with the same due date; others are refused", async () => {
    const c = await customer();
    const support = await admin("support");
    const owner = await admin("owner");
    const first = await openCustomerDataRequest(support, {
      userId: c.userId,
      kind: "deletion",
      ip: IP,
    });
    expect(first.status).toBe("opened");
    expect(first.request.dueAt).toEqual(dataRequestDueAt(first.request.requestedAt));
    const again = await openCustomerDataRequest(owner, {
      userId: c.userId,
      kind: "deletion",
      ip: IP,
    });
    expect(again).toEqual({ status: "already-open", request: first.request });
    for (const role of ["moderator", "finance"] as const) {
      expect(
        (
          await appError(() =>
            openCustomerDataRequest(mintAdminScope({ userId: support.userId, role }), {
              userId: c.userId,
              kind: "export",
              ip: IP,
            }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    const [opened] = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, first.request.id));
    expect(opened?.action).toBe("data_request.opened");
    expect(JSON.stringify(opened?.meta)).not.toContain(emailOf(c));
  });

  it("a request committed while ours waits on the one-open index is the one returned (same due date)", async () => {
    const c = await customer();
    const first = await admin("owner");
    const firstId = newId();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inserted = (): void => undefined;
    const ready = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const holder = db().transaction(async (tx) => {
      await tx.insert(dataRequests).values({
        id: firstId,
        userId: c.userId,
        kind: "deletion",
        source: "admin",
        requestedBy: first.userId,
        dueAt: new Date(), // the guard sets the real one
      });
      inserted();
      await gate;
    });
    await ready;
    const ours = openCustomerDataRequest(await admin("support"), {
      userId: c.userId,
      kind: "deletion",
      ip: IP,
    });
    // Ours passed its pre-check (nothing committed yet) and now waits on the unique index.
    for (let i = 0; i < 200; i += 1) {
      const waiting = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (([...waiting][0]?.n ?? 0) > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    release();
    await holder;
    const got = await ours;
    expect(got).toMatchObject({ status: "already-open", request: { id: firstId } });
  });

  it("two admins at once get one request", async () => {
    const c = await customer();
    const [a, b] = await Promise.all([
      openCustomerDataRequest(await admin("support"), { userId: c.userId, kind: "export", ip: IP }),
      openCustomerDataRequest(await admin("owner"), { userId: c.userId, kind: "export", ip: IP }),
    ]);
    expect(a.request.id).toBe(b.request.id);
    expect(
      (await db().select().from(dataRequests).where(eq(dataRequests.userId, c.userId))).length,
    ).toBe(1);
  });

  it("refuses an unknown, erased or admin account", async () => {
    const support = await admin("support");
    expect(
      (
        await appError(() =>
          openCustomerDataRequest(support, { userId: newId(), kind: "export", ip: IP }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    const erased = await customer();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.userId));
    expect(
      (
        await appError(() =>
          openCustomerDataRequest(support, { userId: erased.userId, kind: "export", ip: IP }),
        )
      ).code,
    ).toBe("CONFLICT");
    const other = await admin("finance");
    expect(
      (
        await appError(() =>
          openCustomerDataRequest(support, { userId: other.userId, kind: "export", ip: IP }),
        )
      ).code,
    ).toBe("CONFLICT");
  });

  it("a customer asks for their own export, at most 3 times in 30 days", async () => {
    const c = await customer();
    for (let i = 0; i < SELF_EXPORTS_PER_30_DAYS; i += 1) {
      const r = await requestOwnDataExport(c, { ip: IP });
      expect(r.status).toBe("opened");
      expect(r.request.source).toBe("self");
      // Finish it so the next one can open (one open per kind).
      await db()
        .update(dataRequests)
        .set({ status: "failed", finishedAt: new Date(), failure: "test" })
        .where(eq(dataRequests.id, r.request.id));
    }
    expect((await appError(() => requestOwnDataExport(c, { ip: IP }))).code).toBe("RATE_LIMITED");
  });

  it("RLS: a customer opens only their own, reads only their own, and can't change a request", async () => {
    const a = await customer();
    const b = await customer();
    const mine = await requestOwnDataExport(a, { ip: IP });
    await requestOwnDataExport(b, { ip: IP });
    const seen = await withScope(a, (q) =>
      q.select({ userId: dataRequests.userId }).from(dataRequests),
    );
    expect(seen.map((r) => r.userId)).toEqual([a.userId]);
    // The file's key, the link's hash and who asked are the worker's, never the web role's (column grants).
    for (const column of ["file_key", "link_token_hash", "requested_by"]) {
      expect(
        await pgCode(() =>
          withScope(a, (q) =>
            q.execute(sql`SELECT ${sql.identifier(column)} FROM data_requests LIMIT 1`),
          ),
        ),
        column,
      ).toBe(DENIED);
    }
    // A customer asks only for an export here; a deletion request is P5-01's (and the admin's) to open.
    expect(
      await pgCode(() =>
        transaction(a, (tx) =>
          tx.insert(dataRequests).values({
            userId: a.userId,
            kind: "deletion",
            source: "self",
            requestedBy: a.userId,
            dueAt: new Date(),
          }),
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        transaction(a, (tx) =>
          tx.insert(dataRequests).values({
            userId: b.userId,
            kind: "export",
            source: "self",
            requestedBy: a.userId,
            dueAt: new Date(),
          }),
        ),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() =>
        withScope(a, (q) =>
          q
            .update(dataRequests)
            .set({ status: "cancelled" })
            .where(eq(dataRequests.id, mine.request.id)),
        ),
      ),
    ).toBe(DENIED);
    // The guard sets the due date whatever the insert says.
    const [row] = await db()
      .insert(dataRequests)
      .values({
        userId: b.userId,
        kind: "deletion",
        source: "self",
        requestedBy: b.userId,
        requestedAt: new Date("2027-01-31T12:00:00Z"),
        dueAt: new Date("2030-01-01T00:00:00Z"),
      })
      .returning();
    expect(row?.dueAt).toEqual(new Date("2027-02-28T12:00:00Z"));
    expect(row?.dueAt).toEqual(dataRequestDueAt(new Date("2027-01-31T12:00:00Z")));
    // [IC-4] Never later than 30 days: after a 31-day month that is the day before the same date.
    await db().delete(dataRequests).where(eq(dataRequests.id, row!.id));
    const [march] = await db()
      .insert(dataRequests)
      .values({
        userId: b.userId,
        kind: "deletion",
        source: "self",
        requestedBy: b.userId,
        requestedAt: new Date("2027-03-10T12:00:00Z"),
        dueAt: new Date("2030-01-01T00:00:00Z"),
      })
      .returning();
    expect(march?.dueAt).toEqual(new Date("2027-04-09T12:00:00Z"));
    expect(march?.dueAt).toEqual(dataRequestDueAt(new Date("2027-03-10T12:00:00Z")));
  });
});

describe("[P2-13] the export job", () => {
  it("writes every category, the files, and no other person's identity; open fraud checks are withheld", async () => {
    const w = await richCustomer();
    const { requestId, result } = await exportFor(await admin("support"), w.c.userId);
    expect(result).toMatchObject({ requestId, files: 1 });
    const zip = await zipOf(w.c.userId, requestId);
    const names = Object.keys(zip);
    for (const s of DSAR_SOURCES) expect(names, s.category).toContain(`${s.category}.csv`);
    expect(names).toEqual(expect.arrayContaining(["data.json", "about.txt"]));
    expect(names.filter((n) => n.startsWith("files/receipts/"))).toHaveLength(1);

    const json = strFromU8(zip["data.json"] as Uint8Array);
    const data = (JSON.parse(json) as { data: Record<string, Array<Record<string, unknown>>> })
      .data;
    for (const s of DSAR_SOURCES) {
      for (const row of data[s.category] ?? [])
        expect(Object.keys(row), s.category).toEqual([...s.columns]);
    }
    expect(data.profile?.[0]).toMatchObject({
      full_name: "Priya Patel",
      phone: "+447400123456",
      email: emailOf(w.c),
    });
    expect(data.memberships).toHaveLength(1);
    expect(data.requests?.[0]).toMatchObject({ amount_pence: 450, decided_by: "owner" });
    expect(data.receipts?.[0]?.pdf_file).toMatch(/^files\/receipts\//);
    expect(data.shop_notes?.[0]).toMatchObject({ note: "Likes oat milk", written_by: "staff" });
    expect(data.phone_number_views?.[0]).toMatchObject({ viewed_by: "staff" });
    expect(data.saved_offers).toEqual([
      expect.objectContaining({ shop: "Brew & Bloom Café", offer: "Two-for-one flat white" }),
    ]);
    // C-204: their own claim and private offer only.
    expect(data.offer_claims).toEqual([
      expect.objectContaining({
        shop: "Brew & Bloom Café",
        offer: "Free cookie with any coffee",
        claim_number: 1,
        confirmed_at: null,
        confirmed_by: null,
      }),
    ]);
    expect(data.private_offers).toEqual([
      expect.objectContaining({
        shop: "Brew & Bloom Café",
        offer: "Just for you: a free muffin",
        status: "sent",
        answered_at: null,
        flagged_for_review_at: expect.any(String) as string,
      }),
    ]);
    // P3-01: their own feedback only, with the words they chose and wrote.
    expect(data.feedback).toEqual([
      {
        shop: "Brew & Bloom Café",
        receipt_number: expect.any(Number) as number,
        stars: 2,
        what_stood_out: "Long wait",
        note: "Waited twenty minutes.",
        ai_help_used: true,
        sent_at: expect.any(String) as string,
        shop_reply: "Sorry.",
        replied_at: expect.any(String) as string,
      },
    ]);
    expect(data.notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "request_expired", shop: "Brew & Bloom Café" }),
      ]),
    );
    expect(data.fraud_checks).toEqual([
      expect.objectContaining({
        rule: "award.same_device",
        outcome: "dismissed",
        details: { signal: "ip+ua", matches: 2 },
      }),
    ]);

    // No other person's id, name or email anywhere in the zip's text.
    const text = names
      .filter((n) => !n.startsWith("files/"))
      .map((n) => strFromU8(zip[n] as Uint8Array))
      .join("\n");
    for (const needle of [
      w.owner.id,
      w.staffer.id,
      w.owner.email,
      w.staffer.email,
      "Olive Owner",
      "Sid Staffer",
      w.other.userId,
      "Somebody else's private treat",
      "Somebody else's private note",
    ])
      expect(text, needle).not.toContain(needle);

    const row = await requestRow(requestId);
    expect(row).toMatchObject({
      status: "ready",
      fileKey: dsarFileKey({ userId: w.c.userId, id: requestId }),
    });
    const [notice] = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.type, "data_export_ready"));
    expect(notice?.userId).toBe(w.c.userId);
    const mails = await db()
      .select()
      .from(outbox)
      .where(sql`${outbox.payload}::text LIKE ${`%${requestId}%`}`);
    expect(mails.map((m) => `${m.queue}:${m.jobName}`)).toEqual(
      expect.arrayContaining(["exports:dsar-export", "email:data-export-ready"]),
    );
  });

  it("a user with no memberships gets a valid, mostly empty export", async () => {
    const c = await customer();
    const { requestId, result } = await exportFor(c, c.userId);
    expect(result).toMatchObject({ requestId, files: 0 });
    const zip = await zipOf(c.userId, requestId);
    const data = (
      JSON.parse(strFromU8(zip["data.json"] as Uint8Array)) as { data: Record<string, unknown[]> }
    ).data;
    expect(data.profile).toHaveLength(1);
    expect(data.memberships).toEqual([]);
    // Buffer keeps the BOM (TextDecoder would drop it).
    expect(Buffer.from(zip["ledger.csv"] as Uint8Array).toString("utf8")).toMatch(
      /^\uFEFFshop,membership_id,type,[^\r\n]*\r\n$/,
    );
  });

  it("runs only as the requester, fails over the size cap, and cancels for an erased account", async () => {
    const c = await customer();
    const support = await admin("support");
    const opened = await openCustomerDataRequest(support, {
      userId: c.userId,
      kind: "export",
      ip: IP,
    });
    expect(await runDsarExportJob({ requestId: opened.request.id }, c)).toEqual({
      requestId: opened.request.id,
      failed: "scope_mismatch",
    });

    const c2 = await customer();
    const o2 = await openCustomerDataRequest(support, {
      userId: c2.userId,
      kind: "export",
      ip: IP,
    });
    expect(
      await runDsarExportJob({ requestId: o2.request.id }, support, { maxBytes: 100 }),
    ).toEqual({
      requestId: o2.request.id,
      failed: "too_large",
    });
    expect(await requestRow(o2.request.id)).toMatchObject({
      status: "failed",
      failure: "too_large",
      fileKey: null,
    });

    const c3 = await customer();
    const o3 = await requestOwnDataExport(c3, { ip: IP });
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, c3.userId));
    expect(await runDsarExportJob({ requestId: o3.request.id }, c3)).toEqual({
      requestId: o3.request.id,
      cancelled: "erased",
    });

    const c4 = await customer();
    const owner = await admin("owner");
    const o4 = await openCustomerDataRequest(owner, { userId: c4.userId, kind: "export", ip: IP });
    await db().execute(
      sql`UPDATE admin_members SET active = false WHERE user_id = ${owner.userId}::uuid`,
    );
    expect(await runDsarExportJob({ requestId: o4.request.id }, owner)).toEqual({
      requestId: o4.request.id,
      failed: "requester_not_admin",
    });
  });

  it("[11] an erasure during the upload: the job deletes its own file", async () => {
    const c = await customer();
    const opened = await requestOwnDataExport(c, { ip: IP });
    const put = privateStorage.put.bind(privateStorage);
    const spy = vi.spyOn(privateStorage, "put").mockImplementation(async (key, body, type) => {
      await put(key, body, type);
      await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, c.userId));
    });
    try {
      expect(await runDsarExportJob({ requestId: opened.request.id }, c)).toEqual({
        requestId: opened.request.id,
        skipped: "erased-after",
      });
    } finally {
      spy.mockRestore();
    }
    expect(
      await privateStorage.get(dsarFileKey({ userId: c.userId, id: opened.request.id })),
    ).toBeNull();
    expect(await requestRow(opened.request.id)).toMatchObject({ fileKey: null });
  });
});

describe("[P2-13] delivery and download", () => {
  async function readyExport() {
    const c = await customer();
    const { requestId } = await exportFor(c, c.userId);
    return { c, requestId };
  }

  it("the mail carries a link whose token (in the fragment) downloads the file; the database keeps only its hash", async () => {
    const { c, requestId } = await readyExport();
    expect(await sendDsarReadyMail(requestId)).toEqual({ sent: true });
    const mail = await latestEmailTo(emailOf(c), { subject: "data is ready" });
    const url = new URL(mail.text.match(/https?:\/\/\S+/)?.[0] ?? "");
    expect(url.origin).toBe(new URL(env().APP_URL).origin);
    expect(url.search).toBe("");
    const [id, token] = url.hash.slice(1).split(".");
    expect(id).toBe(requestId);
    const row = await requestRow(requestId);
    expect(row?.linkTokenHash).toBe(
      createHash("sha256")
        .update(token ?? "")
        .digest("hex"),
    );
    expect(JSON.stringify(row)).not.toContain(token);
    const anon = publicScope("test: the emailed link");
    expect(await takeDsarDownload(anon, requestId, row?.linkTokenHash ?? "")).toMatchObject({
      userId: c.userId,
      downloads: 1,
    });
    expect(await takeDsarDownload(anon, requestId, "0".repeat(64))).toBeNull();
  });

  it("the owner downloads from their account; another customer and an admin get nothing; at most 5 in all", async () => {
    const { c, requestId } = await readyExport();
    const other = await customer();
    expect(await takeDsarDownload(other, requestId, null)).toBeNull();
    const asAdmin = await withScope(await admin("owner"), (q) =>
      q.execute(sql`SELECT * FROM public.dsar_take_download(${requestId}::uuid, NULL)`),
    );
    expect([...asAdmin]).toEqual([]);
    for (let i = 1; i <= 5; i += 1)
      expect((await takeDsarDownload(c, requestId, null))?.downloads).toBe(i);
    expect(await takeDsarDownload(c, requestId, null)).toBeNull();
  });

  it("refuses a download after 7 days, and the sweep deletes the file then", async () => {
    const { c, requestId } = await readyExport();
    const key = dsarFileKey({ userId: c.userId, id: requestId });
    // finished_at is fixed once finished (guard): age it as the owner without the guard's view.
    await db().execute(sql`ALTER TABLE data_requests DISABLE TRIGGER data_requests_guard`);
    try {
      await db()
        .update(dataRequests)
        .set({ finishedAt: new Date(Date.now() - DSAR_FILE_DAYS * 86_400_000 - 60_000) })
        .where(eq(dataRequests.id, requestId));
    } finally {
      await db().execute(sql`ALTER TABLE data_requests ENABLE TRIGGER data_requests_guard`);
    }
    expect(await takeDsarDownload(c, requestId, null)).toBeNull();
    const swept = await sweepDsarExports(systemScope("test: DSAR sweep"));
    expect(swept.swept).toBeGreaterThanOrEqual(1);
    expect(await privateStorage.get(key)).toBeNull();
    expect(await requestRow(requestId)).toMatchObject({ fileKey: null, linkTokenHash: null });
  });
});

describe("[P2-13] Me's export-ready notice (step G3)", () => {
  it("shows the owner's ready export with its end and the downloads left, never another's; gone when used up or swept", async () => {
    const c = await customer();
    expect((await readMeNotices(c)).dataExport).toBeNull();
    const { requestId } = await exportFor(c, c.userId);
    const finishedAt = (await requestRow(requestId))?.finishedAt;
    expect(finishedAt).toBeInstanceOf(Date);
    expect((await readMeNotices(c)).dataExport).toEqual({
      requestId,
      availableUntil: new Date((finishedAt?.getTime() ?? 0) + DSAR_FILE_DAYS * 86_400_000),
      downloadsLeft: 5,
    });
    // Another customer's Me shows nothing of it.
    expect((await readMeNotices(await customer())).dataExport).toBeNull();
    await takeDsarDownload(c, requestId, null);
    expect((await readMeNotices(c)).dataExport?.downloadsLeft).toBe(4);
    for (let i = 0; i < 4; i += 1) await takeDsarDownload(c, requestId, null);
    expect((await readMeNotices(c)).dataExport).toBeNull();

    // Past its 7 days (the sweep then deletes the file): no notice.
    const second = await customer();
    const { requestId: secondId } = await exportFor(second, second.userId);
    expect((await readMeNotices(second)).dataExport?.requestId).toBe(secondId);
    const later = new Date(Date.now() + DSAR_FILE_DAYS * 86_400_000 + 60_000);
    expect((await readMeNotices(second, later)).dataExport).toBeNull();
  });
});

describe("[P2-13] the download routes (POST, same origin, form body)", () => {
  const origin = (): string => new URL(env().APP_URL).origin;
  const post = (
    path: string,
    form: Record<string, string>,
    headers: Record<string, string> = { origin: origin() },
  ) =>
    new Request(`${origin()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(form).toString(),
    });
  const reason = (res: Response): string | null =>
    new URL(res.headers.get("location") ?? "http://x/").searchParams.get("data");
  const as = async (userId: string) =>
    loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });

  async function linked() {
    const c = await customer();
    const { requestId } = await exportFor(c, c.userId);
    expect(await sendDsarReadyMail(requestId)).toEqual({ sent: true });
    const mail = await latestEmailTo(emailOf(c), { subject: "data is ready" });
    const url = new URL(mail.text.match(/https?:\/\/\S+/)?.[0] ?? "");
    const [, token] = url.hash.slice(1).split(".");
    return { c, requestId, token: token ?? "" };
  }

  it("the emailed link downloads the zip once per POST; a wrong, malformed or missing token, another origin or an oversized form go back to the page", async () => {
    const { requestId, token } = await linked();
    const ok = await linkDownload(post("/api/data-export", { requestId, token }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/zip");
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect(ok.headers.get("content-disposition")).toMatch(/^attachment; filename=".+\.zip"$/);
    expect(Object.keys(unzipSync(new Uint8Array(await ok.arrayBuffer())))).toContain("data.json");
    const audits = await db().select().from(auditLogs).where(eq(auditLogs.entityId, requestId));
    expect(audits.map((a) => a.action)).toContain("data_request.downloaded");

    const wrong = await linkDownload(
      post("/api/data-export", { requestId, token: "A".repeat(43) }),
    );
    expect([wrong.status, reason(wrong)]).toEqual([303, "expired"]);
    expect(
      reason(await linkDownload(post("/api/data-export", { requestId, token: "short" }))),
    ).toBe("expired");
    expect(reason(await linkDownload(post("/api/data-export", {})))).toBe("expired");
    expect(
      reason(
        await linkDownload(
          post("/api/data-export", { requestId, token }, { origin: "https://evil.example" }),
        ),
      ),
    ).toBe("denied");
    expect(
      reason(
        await linkDownload(
          post(
            "/api/data-export",
            { requestId, token },
            { origin: origin(), "content-length": "5000" },
          ),
        ),
      ),
    ).toBe("expired");
    expect(
      reason(await linkDownload(post("/api/data-export", { requestId, token: "x".repeat(2_000) }))),
    ).toBe("expired");
    // [P5-14] No declared length: read only up to the cap, even with a valid id and token in it (C-231).
    const chunked = chunkedBody(100_000, { prefix: `requestId=${requestId}&token=${token}&x=` });
    const streamed = await linkDownload(
      new Request(`${origin()}/api/data-export`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: origin() },
        ...chunked.init,
      }),
    );
    expect(reason(streamed)).toBe("expired");
    expect(chunked.sent()).toBeLessThanOrEqual(2 * 1024);
  });

  it("[P5-14] the export's row is free while its file is read, and the download is counted after", async () => {
    const { requestId, token } = await linked();
    const read = privateStorage.get.bind(privateStorage);
    let countDuring: number | undefined;
    const spy = vi.spyOn(privateStorage, "get").mockImplementation(async (key, max) => {
      const file = await read(key, max);
      // NOWAIT: 55P03 when the download still holds the row.
      const [row] = await db().execute<{ n: number }>(
        sql`SELECT download_count AS n FROM data_requests WHERE id = ${requestId}::uuid FOR UPDATE NOWAIT`,
      );
      countDuring = row?.n;
      return file;
    });
    try {
      const ok = await linkDownload(post("/api/data-export", { requestId, token }));
      expect(ok.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(countDuring).toBe(0);
    expect((await requestRow(requestId))?.downloadCount).toBe(1);
  });

  it("[P5-14] a download refused by the time its file is read hands nothing over (the 5 were used up meanwhile)", async () => {
    const { requestId, token } = await linked();
    const hash = (await requestRow(requestId))?.linkTokenHash ?? "";
    const read = privateStorage.get.bind(privateStorage);
    const spy = vi.spyOn(privateStorage, "get").mockImplementation(async (key, max) => {
      const file = await read(key, max);
      for (let i = 0; i < 5; i += 1)
        await takeDsarDownload(publicScope("test: the emailed link"), requestId, hash);
      return file;
    });
    try {
      const late = await linkDownload(post("/api/data-export", { requestId, token }));
      expect([late.status, reason(late)]).toEqual([303, "expired"]);
    } finally {
      spy.mockRestore();
    }
    expect((await requestRow(requestId))?.downloadCount).toBe(5);
    const audits = await db().select().from(auditLogs).where(eq(auditLogs.entityId, requestId));
    expect(audits.map((a) => a.action)).not.toContain("data_request.downloaded");
  });

  it("[P5-14] many requests for one export at once read its file twice at most; the next one after them is served", async () => {
    const { requestId, token } = await linked();
    const read = privateStorage.get.bind(privateStorage);
    let reading = 0;
    let most = 0;
    const spy = vi.spyOn(privateStorage, "get").mockImplementation(async (key, max) => {
      reading += 1;
      most = Math.max(most, reading);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const file = await read(key, max);
      reading -= 1;
      return file;
    });
    try {
      const all = await Promise.all(
        Array.from({ length: 8 }, () =>
          linkDownload(post("/api/data-export", { requestId, token })),
        ),
      );
      expect(most).toBeLessThanOrEqual(2);
      const refused = all.filter((r) => r.status !== 200);
      expect(refused.length).toBeGreaterThan(0);
      expect(new Set(refused.map(reason))).toEqual(new Set(["limited"]));
    } finally {
      spy.mockRestore();
    }
    const after = await linkDownload(post("/api/data-export", { requestId, token }));
    expect(after.status).toBe(200);
  });

  it("[P5-14] a refused link never reads the store", async () => {
    const { requestId } = await linked();
    const spy = vi.spyOn(privateStorage, "get");
    try {
      const wrong = await linkDownload(
        post("/api/data-export", { requestId, token: "A".repeat(43) }),
      );
      expect(reason(wrong)).toBe("expired");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("a stored file that is gone (or a key it can't have) is refused like an expired link", async () => {
    const { c, requestId, token } = await linked();
    await privateStorage.delete(dsarFileKey({ userId: c.userId, id: requestId }));
    expect(reason(await linkDownload(post("/api/data-export", { requestId, token })))).toBe(
      "expired",
    );
    // [L9] counted only when the file was really read: the failed attempt used up none of the 5.
    const [after] = await db()
      .select({ n: dataRequests.downloadCount })
      .from(dataRequests)
      .where(eq(dataRequests.id, requestId));
    expect(after?.n).toBe(0);
    const other = await linked();
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE data_requests DISABLE TRIGGER data_requests_guard`);
      await tx
        .update(dataRequests)
        .set({ fileKey: `dsar/${newId()}/${other.requestId}.zip` })
        .where(eq(dataRequests.id, other.requestId));
      await tx.execute(sql`ALTER TABLE data_requests ENABLE TRIGGER data_requests_guard`);
    });
    expect(
      reason(
        await linkDownload(
          post("/api/data-export", { requestId: other.requestId, token: other.token }),
        ),
      ),
    ).toBe("expired");
  });

  it("the signed-in customer downloads their own; nobody signed in gets 401; another customer, an admin and a malformed id are sent back", async () => {
    const c = await customer();
    const { requestId } = await exportFor(c, c.userId);
    const me = await as(c.userId);
    const ok = await runAsPrincipal(me, () =>
      ownDownload(post("/api/me/data-export", { requestId })),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/zip");

    const anon = await runAsPrincipal(null, () =>
      ownDownload(post("/api/me/data-export", { requestId })),
    );
    expect(anon.status).toBe(401);
    const other = await customer();
    const theirs = await runAsPrincipal(await as(other.userId), () =>
      ownDownload(post("/api/me/data-export", { requestId })),
    );
    expect(reason(theirs)).toBe("expired");
    const owner = await admin("owner");
    const asAdmin = await runAsPrincipal(await as(owner.userId), () =>
      ownDownload(post("/api/me/data-export", { requestId })),
    );
    expect(reason(asAdmin)).toBe("expired");
    expect(
      reason(await runAsPrincipal(me, () => ownDownload(post("/api/me/data-export", {})))),
    ).toBe("expired");
    expect(
      reason(
        await runAsPrincipal(me, () =>
          ownDownload(
            post("/api/me/data-export", { requestId }, { origin: "https://evil.example" }),
          ),
        ),
      ),
    ).toBe("denied");
  });
});
