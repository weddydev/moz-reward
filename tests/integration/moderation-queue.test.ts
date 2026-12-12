import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import { type AdminScope, mintAdminScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, listingPhotos, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { readModerationPhoto } from "@/server/repos/moderation-queue";
import { decideItem, openOnSight } from "@/server/services/moderation";
import {
  QUEUE_PAGE_SIZE,
  readAppealsPage,
  readItemPage,
  readQueuePage,
} from "@/server/services/moderation-queue";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-04] step F (plan §4.2): the moderator's reads against the real database as the web role under RLS. The queue's
 * order, filters and keyset pages; one item's content, seller card, reports (reporter first name + member ID) and
 * history; the appeals queue with "your own decision"; the photo read; the walls (Support and Finance refused by the
 * service and by RLS; feedback rows readable only once reported). The queue is shared by every test in this
 * database, so each check looks at this test's own rows.
 */

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

async function admin(role: AdminScope["role"] = "moderator"): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

async function seller(fullName = "Priya Shah"): Promise<{ id: string; code: string }> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, {
    fullName,
    isAdultConfirmed: true,
    adultConfirmedAt: new Date(),
  });
  const code = sellerCode();
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted) VALUES (${u.id}, ${code}, 3)`,
  );
  return { id: u.id, code };
}

async function listing(sellerId: string, title: string, status = "active"): Promise<string> {
  const id = newId();
  await db()
    .execute(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category,
      area_label, seller_type, expires_at)
    VALUES (${id}, ${sellerId}, ${status}, ${title}, 'Collection only.', 2500, 'home', 'Leeds', 'private',
            now() + interval '30 days')`);
  return id;
}

/** An open item straight into the table (guards off), due at `due`. */
async function item(
  kind: "listing" | "seller" | "offer" | "feedback",
  targetId: string,
  due: string,
  over: { subject?: string; source?: string; terms?: string[] } = {},
): Promise<string> {
  const id = newId();
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`INSERT INTO moderation_items (id, kind, target_id, subject_user_id, source, matched_terms,
        opened_at, sla_due_at)
      VALUES (${id}, ${kind}::moderation_item_kind, ${targetId}, ${over.subject ?? null},
              ${over.source ?? "report"}::moderation_source, ${`{${(over.terms ?? []).join(",")}}`}::text[],
              ${due}::timestamptz - make_interval(hours => ${REPORT_REVIEW_HOURS}), ${due}::timestamptz)`);
  });
  return id;
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return "allowed";
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("[P4-04] the moderation queue (plan §4.2)", () => {
  it("[P4-04] open items soonest due first; kind, past-due and decided filters; the counts", async () => {
    const m = await admin();
    const s = await seller();
    const a = await listing(s.id, "Queue lamp A");
    const b = await listing(s.id, "Queue lamp B");
    const late = await item("listing", a, "2001-01-01T10:00:00Z", {
      subject: s.id,
      source: "keyword",
      terms: ["vape"],
    });
    const soon = await item("listing", b, "2001-01-01T11:00:00Z", { subject: s.id });
    const later = await item("seller", s.id, "2099-01-01T10:00:00Z", { subject: s.id });

    const all = await readQueuePage(m, {
      status: "open",
      kind: null,
      breached: false,
      after: null,
    });
    const mine = all.items.filter((i) => [late, soon].includes(i.id));
    expect(ids(mine)).toEqual([late, soon]);
    expect(mine[0]).toMatchObject({
      title: "Queue lamp A",
      source: "keyword",
      matchedTerms: ["vape"],
    });
    expect(all.counts.open).toBeGreaterThanOrEqual(3);
    expect(all.counts.breached).toBeGreaterThanOrEqual(2);

    const sellers = await readQueuePage(m, {
      status: "open",
      kind: "seller",
      breached: false,
      after: null,
    });
    expect(sellers.items.every((i) => i.kind === "seller")).toBe(true);
    expect(ids(sellers.items)).toContain(later);
    expect(sellers.items.find((i) => i.id === later)?.title).toBe(`Seller ${s.code}`);

    const breached = await readQueuePage(m, {
      status: "open",
      kind: null,
      breached: true,
      after: null,
    });
    expect(ids(breached.items)).toEqual(expect.arrayContaining([late, soon]));
    expect(ids(breached.items)).not.toContain(later);

    // Decided: newest first, never in the open list.
    await transaction(m, (tx) =>
      decideItem(
        m,
        { itemId: soon, action: "dismiss", reason: null, expectedVersion: 1 },
        { tx, ip: "local", afterCommit: () => undefined, bumpFeed: async () => {} },
      ),
    );
    const open = await readQueuePage(m, {
      status: "open",
      kind: null,
      breached: false,
      after: null,
    });
    expect(ids(open.items)).not.toContain(soon);
    const decided = await readQueuePage(m, {
      status: "decided",
      kind: null,
      breached: false,
      after: null,
    });
    expect(decided.items[0]?.id).toBe(soon);
    expect(decided.items[0]?.decidedAt).toBeInstanceOf(Date);
  });

  it("[P4-04] keyset pages: no item skipped or repeated", async () => {
    const m = await admin();
    const s = await seller();
    const made: string[] = [];
    // Due long ago, a minute apart, so they sort first and in this order (ids break ties).
    for (let n = 0; n < QUEUE_PAGE_SIZE + 2; n++) {
      const t = await listing(s.id, `Paged ${String(n)}`);
      made.push(await item("listing", t, `1990-01-01T00:${String(n).padStart(2, "0")}:00Z`));
    }
    const one = await readQueuePage(m, {
      status: "open",
      kind: "listing",
      breached: false,
      after: null,
    });
    expect(one.items).toHaveLength(QUEUE_PAGE_SIZE);
    expect(one.next).not.toBeNull();
    const two = await readQueuePage(m, {
      status: "open",
      kind: "listing",
      breached: false,
      after: one.next,
    });
    const seen = [...ids(one.items), ...ids(two.items)].filter((id) => made.includes(id));
    expect(seen).toEqual(made);
  });

  it("[P4-04] one item: content, photos, seller card, reports with the reporter's first name and member ID, history", async () => {
    const m = await admin();
    const s = await seller("Priya Shah");
    const listingId = await listing(s.id, "Item page kettle");
    const photo = newId();
    await db()
      .insert(uploads)
      .values({
        id: photo,
        shopId: null,
        ownerUserId: s.id,
        requestedBy: s.id,
        purpose: "listing",
        contentType: "image/jpeg",
        size: 1000,
        status: "ready",
        expiresAt: new Date(Date.now() + 5 * 60_000),
        submittedAt: new Date(),
        etag: "etag",
        processedAt: new Date(),
        attachedAt: new Date(),
        variants: [
          { format: "webp", width: 640, height: 480, key: `listing-photos/${photo}/x-640.webp` },
        ],
      });
    await db().insert(listingPhotos).values({ listingId, uploadId: photo, position: 0 });
    const itemId = await item("listing", listingId, "2099-01-01T00:00:00Z", { subject: s.id });
    const reporter = await makeUser({ password: null });
    const profile = await makeCustomerProfile(reporter.id, { fullName: "Sam Patel" });
    await db()
      .execute(sql`INSERT INTO moderation_reports (id, item_id, reporter_id, reason, details)
      VALUES (${newId()}, ${itemId}, ${reporter.id}, 'scam', 'Wants a bank transfer first')`);

    const p = await readItemPage(m, itemId);
    expect(p.item).toMatchObject({ id: itemId, kind: "listing", status: "open", version: 1 });
    expect(p.target).toMatchObject({
      kind: "listing",
      live: true,
      title: "Item page kettle",
      status: "active",
      photoIds: [photo],
    });
    expect(p.seller).toMatchObject({
      sellerCode: s.code,
      fullName: "Priya Shah",
      activeStrikes: 0,
      suspension: null,
    });
    expect(p.reports).toEqual([
      expect.objectContaining({
        reason: "scam",
        details: "Wants a bank transfer first",
        reporterName: "Sam Patel",
        reporterMemberId: profile.memberId,
      }),
    ]);
    expect(p.viewerReported).toBe(false);
    expect(p.history).toEqual([]);

    // The moderator's photo read: this listing's ready photo; not a random id.
    expect(await readModerationPhoto(m, photo)).toMatchObject({ id: photo });
    expect(await readModerationPhoto(m, newId())).toBeNull();

    // A removal: history names the moderator; the seller card counts the strike.
    await transaction(m, (tx) =>
      decideItem(
        m,
        { itemId, action: "remove", reason: "Counterfeit goods", expectedVersion: 1 },
        { tx, ip: "local", afterCommit: () => undefined, bumpFeed: async () => {} },
      ),
    );
    const after = await readItemPage(m, itemId);
    expect(after.item.status).toBe("decided");
    expect(after.target).toMatchObject({ status: "removed" });
    expect(after.history).toEqual([
      expect.objectContaining({
        action: "remove",
        reason: "Counterfeit goods",
        appealStatus: null,
      }),
    ]);
    expect(after.seller?.activeStrikes).toBe(1);
    expect(await refusal(() => readItemPage(m, newId()))).toBe("NOT_FOUND");
  });

  it("[P4-04] the appeals queue: open oldest first, the viewer's own decision marked; decided apart", async () => {
    const first = await admin();
    const second = await admin();
    const s = await seller();
    const listingId = await listing(s.id, "Appealed lamp");
    const opened = await transaction(first, (tx) =>
      openOnSight(first, { kind: "listing", listingId }, { tx, ip: "local" }),
    );
    const { actionId } = await transaction(first, (tx) =>
      decideItem(
        first,
        { itemId: opened.itemId, action: "remove", reason: "Prohibited item", expectedVersion: 1 },
        { tx, ip: "local", afterCommit: () => undefined, bumpFeed: async () => {} },
      ),
    );
    const appealId = newId();
    await db().execute(sql`INSERT INTO moderation_appeals (id, action_id, seller_id, text)
      VALUES (${appealId}, ${actionId}, ${s.id}, 'It is a vapour barrier roll.')`);

    const own = await readAppealsPage(first, { status: "open", after: null });
    const row = own.items.find((a) => a.id === appealId);
    expect(row).toMatchObject({
      text: "It is a vapour barrier roll.",
      action: "remove",
      actionReason: "Prohibited item",
      title: "Appealed lamp",
      itemId: opened.itemId,
      mine: true,
    });
    const other = await readAppealsPage(second, { status: "open", after: null });
    expect(other.items.find((a) => a.id === appealId)?.mine).toBe(false);
    expect(other.counts.appeals).toBeGreaterThanOrEqual(1);
    const decided = await readAppealsPage(second, { status: "decided", after: null });
    expect(ids(decided.items)).not.toContain(appealId);
  });

  it("[P4-04] appeals keyset pages: open oldest first, no appeal skipped or repeated", async () => {
    const m = await admin();
    const s = await seller();
    const t = await listing(s.id, "Paged appeals");
    const itemId = await item("listing", t, "1990-01-01T00:00:00Z", { subject: s.id });
    const made: string[] = [];
    // Appealed long ago, a minute apart, so they sort first and in this order (guards off for the backdating).
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      for (let n = 0; n < QUEUE_PAGE_SIZE + 2; n++) {
        const actionId = newId();
        const appealId = newId();
        const at = `1990-01-01T01:${String(n).padStart(2, "0")}:00Z`;
        await tx.execute(sql`INSERT INTO moderation_actions (id, item_id, action, reason, created_at)
          VALUES (${actionId}, ${itemId}, 'warn', 'Misleading photos', ${at}::timestamptz)`);
        await tx.execute(sql`INSERT INTO moderation_appeals (id, action_id, seller_id, text, created_at)
          VALUES (${appealId}, ${actionId}, ${s.id}, ${`Appeal ${String(n)}`}, ${at}::timestamptz)`);
        made.push(appealId);
      }
    });
    const one = await readAppealsPage(m, { status: "open", after: null });
    expect(one.items).toHaveLength(QUEUE_PAGE_SIZE);
    expect(one.next).not.toBeNull();
    const two = await readAppealsPage(m, { status: "open", after: one.next });
    const seen = [...ids(one.items), ...ids(two.items)].filter((id) => made.includes(id));
    expect(seen).toEqual(made);
    expect(ids(two.items).filter((id) => ids(one.items).includes(id))).toEqual([]);
  });

  it("[P4-04] walls: Support and Finance are refused by the service and see no row through RLS; feedback only once reported", async () => {
    for (const role of ["support", "finance"] as const) {
      const a = await admin(role);
      expect(
        await refusal(() =>
          readQueuePage(a, { status: "open", kind: null, breached: false, after: null }),
        ),
      ).toBe("FORBIDDEN");
      expect(await refusal(() => readItemPage(a, newId()))).toBe("FORBIDDEN");
      expect(await refusal(() => readAppealsPage(a, { status: "open", after: null }))).toBe(
        "FORBIDDEN",
      );
    }
    // RLS, under each scope: support reads no item and no listing photo; a customer neither.
    const m = await admin();
    const support = await admin("support");
    const s = await seller();
    const listingId = await listing(s.id, "Walled lamp");
    const itemId = await item("listing", listingId, "2099-01-01T00:00:00Z", { subject: s.id });
    const count = (scope: AdminScope | ReturnType<typeof mintCustomerScope>) =>
      transaction(scope, async (tx) => {
        const [r] = await tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM moderation_items WHERE id = ${itemId}`,
        );
        return r?.n ?? 0;
      });
    expect(await count(m)).toBe(1);
    expect(await count(support)).toBe(0);
    expect(await count(mintCustomerScope({ userId: s.id }))).toBe(0);

    // A feedback row is readable to moderators only once it has a moderation item.
    const shop = await makeShop();
    const author = await makeUser({ password: null });
    const membership = await makeMembership(author.id, shop.id);
    const fb = newId();
    await db().insert(feedback).values({
      id: fb,
      shopId: shop.id,
      membershipId: membership.id,
      stars: 1,
      note: "Rude staff",
      idempotencyKey: newId(),
    });
    const notes = () =>
      transaction(m, async (tx) =>
        tx.execute<{ note: string | null }>(sql`SELECT note FROM feedback WHERE id = ${fb}`),
      );
    expect(await notes()).toHaveLength(0);
    const fbItem = await item("feedback", fb, "2099-01-01T00:00:00Z");
    expect((await notes())[0]?.note).toBe("Rude staff");
    expect((await readItemPage(m, fbItem)).target).toMatchObject({
      kind: "feedback",
      note: "Rude staff",
      shopName: shop.name,
    });
  });
});
