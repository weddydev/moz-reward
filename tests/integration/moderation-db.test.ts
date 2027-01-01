import { randomInt } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  feedback,
  listings,
  marketplaceSellers,
  marketplaceSuspensions,
  moderationActions,
  moderationItems,
  moderationReports,
  moderationSnapshots,
  sellerStrikes,
  shopStaff,
  users,
} from "@/server/db/schema";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { eraseCustomerRow } from "@/server/repos/erasure";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-04] step C (plan docs/phases/P4-04-plan.md §2, D2–D9; migration 0129; C-212, C-218): the database's own
 * walls for moderation. Raw SQL as the web role (moz_app) under each scope: the held-terms guard, the queue
 * triggers, `moderation_report`, `moderation_decide`, `moderation_appeal`, `moderation_appeal_decide`, strikes and
 * the automatic suspension, the suspension walls, append-only actions, retention and erasure. Rows the web role
 * can't write (history, old actions) are seeded by the owner role.
 */

const DENIED = "42501";
const INVALID = "22023";
const DAY = 86_400_000;

type PgError = { code?: string; constraint_name?: string };

async function pgError(fn: () => Promise<unknown>): Promise<PgError> {
  try {
    await fn();
  } catch (err) {
    const e = err as PgError & { cause?: PgError };
    return e.cause?.code ? e.cause : e;
  }
  return {};
}
const pgCode = async (fn: () => Promise<unknown>) => (await pgError(fn)).code;

const run = (scope: Scope, q: SQL) => withScope(scope, (tx) => tx.execute(q));
const rows = async <T>(scope: Scope, q: SQL): Promise<T[]> =>
  (await withScope(scope, (tx) => tx.execute(q))) as unknown as T[];

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

type Customer = { id: string; scope: Scope };

/** An 18+ customer with a seller record; `posted` listings already posted (3 = past pre-moderation). */
async function customer(o: { posted?: number } = {}): Promise<Customer> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted)
        VALUES (${u.id}, ${sellerCode()}, ${o.posted ?? 3})`,
  );
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

/** A listing created through the web role (the guard decides the status); `terms` are the matcher's hits. */
async function createListing(c: Customer, terms: string[] | null = null): Promise<string> {
  const id = newId();
  const held = terms === null ? sql`NULL` : sql`${`{${terms.join(",")}}`}::text[]`;
  await run(
    c.scope,
    sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
          seller_type, expires_at, held_terms)
        VALUES (${id}, ${c.id}, 'active', 'Oak table', 'Solid oak, seats four.', 4500, 'home_furniture',
          'Leeds', 'private', now(), ${held})`,
  );
  return id;
}

/** A content edit through the web role (version + 1), with the matcher's hits on the new text. */
const editListing = (c: Customer, id: string, title: string, terms: string[] | null = null) =>
  run(
    c.scope,
    sql`UPDATE listings SET title = ${title}, version = version + 1, updated_at = now(),
          held_terms = ${terms === null ? sql`NULL` : sql`${`{${terms.join(",")}}`}::text[]`}
        WHERE id = ${id}`,
  );

async function listingRow(id: string) {
  const [row] = await db().select().from(listings).where(eq(listings.id, id));
  return row!;
}

async function itemOf(kind: string, targetId: string) {
  const r = await db()
    .select()
    .from(moderationItems)
    .where(sql`${moderationItems.kind} = ${kind} AND ${moderationItems.targetId} = ${targetId}`)
    .orderBy(moderationItems.openedAt);
  return r;
}

async function adminScope(role: AdminScope["role"]): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

type Report = { outcome: string; report_id: string | null; item_id: string | null };
async function report(
  scope: Scope,
  kind: string,
  target: string,
  reason: string,
  details: string | null = null,
): Promise<Report> {
  const [r] = await rows<Report>(
    scope,
    sql`SELECT outcome, report_id, item_id FROM moderation_report(${kind}, ${target}::uuid, ${reason}, ${details},
          ${newId()}::uuid, ${newId()}::uuid)`,
  );
  return r!;
}

type Decision = { outcome: string; subject_user_id: string | null; suspended: boolean };
async function decide(
  scope: Scope,
  item: string,
  action: string,
  reason: string | null,
  version = 1,
  actionId: string = newId(),
): Promise<Decision> {
  const [r] = await rows<Decision>(
    scope,
    sql`SELECT outcome, subject_user_id, suspended FROM moderation_decide(${item}::uuid, ${action}, ${reason},
          ${version}, ${actionId}::uuid)`,
  );
  return r!;
}

const appeal = async (scope: Scope, action: string, text = "Please look again.") => {
  const [r] = await rows<{ o: string }>(
    scope,
    sql`SELECT moderation_appeal(${action}::uuid, ${text}, ${newId()}::uuid) AS o`,
  );
  return r!.o;
};

type AppealDecision = { outcome: string; lifted: boolean; restored: boolean };
async function appealDecide(scope: Scope, appealId: string, grant: boolean, reason: string | null) {
  const [r] = await rows<AppealDecision>(
    scope,
    sql`SELECT outcome, lifted, restored FROM moderation_appeal_decide(${appealId}::uuid, ${grant}, ${reason},
          ${newId()}::uuid)`,
  );
  return r!;
}

/** An open item on a listing (a customer's report), ready to decide. */
async function reportedListing(seller: Customer): Promise<{ listing: string; item: string }> {
  const l = await createListing(seller);
  const reporter = await customer();
  const r = await report(reporter.scope, "listing", l, "scam");
  expect(r.outcome).toBe("ok");
  return { listing: l, item: r.item_id! };
}

const suspended = async (user: string) =>
  (
    await db().select().from(marketplaceSuspensions).where(eq(marketplaceSuspensions.userId, user))
  )[0];
const activeStrikes = async (user: string) =>
  (
    await db()
      .select()
      .from(sellerStrikes)
      .where(sql`${sellerStrikes.userId} = ${user} AND ${sellerStrikes.revokedAt} IS NULL`)
  ).length;

describe("[P4-04] held terms and the queue (listings_guard, listings_enqueue; C-212a/b)", () => {
  it("a listing with matcher hits is held for review with its terms; the 4th without hits goes live", async () => {
    const c = await customer();
    const held = await createListing(c, ["vape", "contact:phone", "vape"]);
    expect((await listingRow(held)).status).toBe("pending_review");
    expect((await listingRow(held)).heldTerms).toEqual(["contact:phone", "vape"]);
    const [item] = await itemOf("listing", held);
    expect(item).toMatchObject({
      source: "keyword",
      status: "open",
      subjectUserId: c.id,
      version: 1,
    });
    expect(item!.matchedTerms).toEqual(["contact:phone", "vape"]);
    expect(item!.slaDueAt.getTime() - item!.openedAt.getTime()).toBe(
      REPORT_REVIEW_HOURS * 3_600_000,
    );

    const clean = await createListing(c);
    expect((await listingRow(clean)).status).toBe("active");
    expect(await itemOf("listing", clean)).toEqual([]);
  });

  it("a new seller's first listings are queued as new_seller", async () => {
    const c = await customer({ posted: 0 });
    const l = await createListing(c);
    expect((await listingRow(l)).status).toBe("pending_review");
    expect((await itemOf("listing", l))[0]).toMatchObject({
      source: "new_seller",
      matchedTerms: [],
    });
  });

  it("an edit of an active listing that hits a term goes back to review; the web role never clears terms", async () => {
    const c = await customer();
    const l = await createListing(c);
    await editListing(c, l, "Oak table, email me", ["contact:email"]);
    expect(await listingRow(l)).toMatchObject({
      status: "pending_review",
      heldTerms: ["contact:email"],
    });
    expect((await itemOf("listing", l))[0]).toMatchObject({ source: "keyword", version: 1 });

    // Editing the term away keeps it (merged), and the open item's version rises (a decision on v1 is stale).
    await editListing(c, l, "Oak table", null);
    expect(await listingRow(l)).toMatchObject({
      status: "pending_review",
      heldTerms: ["contact:email"],
    });
    expect((await itemOf("listing", l))[0]!.version).toBe(2);
    await editListing(c, l, "Oak table, vape", ["vape"]);
    expect((await listingRow(l)).heldTerms).toEqual(["contact:email", "vape"]);
    expect((await itemOf("listing", l))[0]).toMatchObject({
      version: 3,
      matchedTerms: ["contact:email", "vape"],
    });
  });

  it("the web role can write held_terms but never read them back (the term is for moderators)", async () => {
    const c = await customer();
    const l = await createListing(c, ["vape"]);
    expect(
      await pgCode(() => run(c.scope, sql`SELECT held_terms FROM listings WHERE id = ${l}`)),
    ).toBe(DENIED);
  });
});

describe("[P4-04] moderation_report (D6, §5)", () => {
  it("a customer reports a live listing once; a repeat gets the same answer; own, pending, removed, ended refused kindly", async () => {
    const seller = await customer();
    const l = await createListing(seller);
    const r1 = await customer();
    const first = await report(r1.scope, "listing", l, "scam", "Asked me to pay by bank transfer.");
    expect(first.outcome).toBe("ok");
    const again = await report(r1.scope, "listing", l, "misleading");
    expect(again).toEqual({
      outcome: "repeat",
      report_id: first.report_id,
      item_id: first.item_id,
    });
    const r2 = await customer();
    expect((await report(r2.scope, "listing", l, "offensive")).item_id).toBe(first.item_id);
    const [item] = await itemOf("listing", l);
    expect(item).toMatchObject({ source: "report", subjectUserId: seller.id });
    expect(
      (await db().select().from(moderationReports).where(eq(moderationReports.itemId, item!.id)))
        .length,
    ).toBe(2);

    expect((await report(seller.scope, "listing", l, "scam")).outcome).toBe("own");
    const pending = await createListing(seller, ["vape"]);
    expect((await report(r1.scope, "listing", pending, "scam")).outcome).toBe("not_found");
    expect((await report(r1.scope, "listing", newId(), "scam")).outcome).toBe("not_found");
    await db()
      .update(listings)
      .set({ status: "removed", endedAt: new Date() })
      .where(eq(listings.id, l));
    expect((await report(r2.scope, "listing", l, "scam")).outcome).toBe("gone");
    const sold = await createListing(seller);
    await db()
      .update(listings)
      .set({ status: "sold", endedAt: new Date() })
      .where(eq(listings.id, sold));
    expect((await report(r1.scope, "listing", sold, "scam")).outcome).toBe("ended");
  });

  it("reasons are checked per target, details ≤ 500, and the scope per kind", async () => {
    const seller = await customer();
    const l = await createListing(seller);
    const r = await customer();
    expect(await pgCode(() => report(r.scope, "listing", l, "harassment"))).toBe(INVALID);
    expect(await pgCode(() => report(r.scope, "listing", l, "scam", "x".repeat(501)))).toBe(
      INVALID,
    );
    expect(await pgCode(() => report(r.scope, "listing", l, "scam", ""))).toBe(INVALID);
    expect(await pgCode(() => report(r.scope, "nonsense", l, "scam"))).toBe(INVALID);
    expect((await report(r.scope, "seller", seller.id, "harassment")).outcome).toBe("ok");
    expect((await report(seller.scope, "seller", seller.id, "scam")).outcome).toBe("own");
    expect(await pgCode(() => report(r.scope, "feedback", newId(), "abusive"))).toBe(DENIED);
    expect(await pgCode(async () => report(await adminScope("owner"), "listing", l, "scam"))).toBe(
      DENIED,
    );
  });

  it("an offer is reported while live; a shop team reports only its own shop's feedback", async () => {
    const shop = await makeShop({ status: "active" });
    const offer = await makeOffer(shop.id);
    const r = await customer();
    const ok = await report(r.scope, "offer", offer, "misleading");
    expect(ok.outcome).toBe("ok");
    expect((await itemOf("offer", offer))[0]).toMatchObject({
      shopId: shop.id,
      subjectUserId: null,
    });

    const author = await customer();
    const m = await makeMembership(author.id, shop.id);
    const [fb] = await db()
      .insert(feedback)
      .values({
        shopId: shop.id,
        membershipId: m.id,
        stars: 1,
        note: "Rude words",
        idempotencyKey: newId(),
      })
      .returning();
    const staff = await makeUser();
    await makeStaff(shop.id, staff.id, "owner");
    const team = mintShopScope({ userId: staff.id, shopId: shop.id, role: "owner" });
    const got = await report(team, "feedback", fb!.id, "abusive");
    expect(got.outcome).toBe("ok");
    const [rep] = await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.id, got.report_id!));
    expect(rep).toMatchObject({ reporterId: staff.id, reporterShopId: shop.id });
    expect((await itemOf("feedback", fb!.id))[0]!.subjectUserId).toBe(author.id);

    const other = await makeShop({ status: "active" });
    const otherStaff = await makeUser();
    await makeStaff(other.id, otherStaff.id, "owner");
    const otherTeam = mintShopScope({ userId: otherStaff.id, shopId: other.id, role: "owner" });
    expect((await report(otherTeam, "feedback", fb!.id, "abusive")).outcome).toBe("not_found");
    expect(await pgCode(() => report(r.scope, "feedback", fb!.id, "abusive"))).toBe(DENIED);
  });

  it("the acknowledgement goes only into the reporter's own inbox (D7)", async () => {
    const r = await customer();
    const other = await customer();
    const insert = (userId: string, type: string) =>
      run(
        r.scope,
        sql`INSERT INTO notifications (id, user_id, type, category, payload)
            VALUES (${newId()}, ${userId}, ${type}, 'transactional', '{}'::jsonb)`,
      );
    await insert(r.id, "report_received");
    expect(await pgCode(() => insert(other.id, "report_received"))).toBe(DENIED);
    expect(await pgCode(() => insert(r.id, "report_decided"))).toBe(DENIED);
  });
});

describe("[P4-04] moderation_decide (§4.2, D2, D3, C-212c/d)", () => {
  it("only an admin Owner or Moderator decides; a reason is required for remove, warn and suspend", async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    for (const scope of [await adminScope("support"), await adminScope("finance"), seller.scope]) {
      expect(await pgCode(() => decide(scope, item, "dismiss", null))).toBe(DENIED);
    }
    const mod = await adminScope("moderator");
    expect(await pgCode(() => decide(mod, item, "remove", null))).toBe(INVALID);
    expect(await pgCode(() => decide(mod, item, "remove", "no"))).toBe(INVALID);
    expect(await pgCode(() => decide(mod, item, "appeal_grant", null))).toBe(INVALID);
    expect((await decide(mod, item, "approve", null, 1)).outcome).toBe("ok");
  });

  it("approve puts a held listing live and clears its terms; the reports are dismissed", async () => {
    const seller = await customer();
    const l = await createListing(seller, ["vape"]);
    const [item] = await itemOf("listing", l);
    const mod = await adminScope("moderator");
    expect(await decide(mod, item!.id, "approve", null)).toMatchObject({
      outcome: "ok",
      suspended: false,
    });
    expect(await listingRow(l)).toMatchObject({ status: "active", heldTerms: null });
    expect((await itemOf("listing", l))[0]).toMatchObject({ status: "decided" });
    expect(await activeStrikes(seller.id)).toBe(0);
    expect((await decide(mod, item!.id, "approve", null)).outcome).toBe("already_decided");
  });

  it("remove ends the listing as removed, keeps a snapshot past the purge, upholds the reports and adds a strike", async () => {
    const seller = await customer();
    const { listing: l, item } = await reportedListing(seller);
    const mod = await adminScope("owner");
    expect((await decide(mod, item, "remove", "Prohibited item")).outcome).toBe("ok");
    const row = await listingRow(l);
    expect(row.status).toBe("removed");
    expect(row.endedAt).not.toBeNull();
    const [snap] = await db()
      .select()
      .from(moderationSnapshots)
      .where(eq(moderationSnapshots.listingId, l));
    expect(snap).toMatchObject({
      sellerId: seller.id,
      title: "Oak table",
      reason: "Prohibited item",
    });
    const reps = await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.itemId, item));
    expect(reps.map((r) => r.status)).toEqual(["upheld"]);
    expect(await activeStrikes(seller.id)).toBe(1);

    // The 30-day purge takes the listing; the snapshot and the action stay.
    await db().execute(sql`DELETE FROM listings WHERE id = ${l}`);
    expect(
      await db().select().from(moderationSnapshots).where(eq(moderationSnapshots.listingId, l)),
    ).toHaveLength(1);
    expect(
      await db().select().from(moderationActions).where(eq(moderationActions.itemId, item)),
    ).toHaveLength(1);
  });

  it("an item edited since the moderator read it is refused as changed; the new version decides", async () => {
    const seller = await customer();
    const l = await createListing(seller, ["vape"]);
    const [item] = await itemOf("listing", l);
    await editListing(seller, l, "Oak table v2");
    const mod = await adminScope("moderator");
    expect((await decide(mod, item!.id, "approve", null, 1)).outcome).toBe("changed");
    expect((await decide(mod, item!.id, "approve", null, 2)).outcome).toBe("ok");
  });

  it("a moderator who reported the item can't decide it; an action that doesn't fit the kind is invalid", async () => {
    const seller = await customer();
    const l = await createListing(seller);
    const u = await makeUser();
    await makeAdmin(u.id, "moderator");
    await makeCustomerProfile(u.id);
    const asCustomer = mintCustomerScope({ userId: u.id });
    const r = await report(asCustomer, "listing", l, "scam");
    const asMod = mintAdminScope({ userId: u.id, role: "moderator" });
    expect((await decide(asMod, r.item_id!, "dismiss", null)).outcome).toBe("conflict");

    const sellerReport = await report((await customer()).scope, "seller", seller.id, "scam");
    const other = await adminScope("moderator");
    expect((await decide(other, sellerReport.item_id!, "approve", null)).outcome).toBe("invalid");
    expect((await decide(other, sellerReport.item_id!, "remove", "Scam seller")).outcome).toBe(
      "invalid",
    );
  });

  it("two moderators deciding the same item at once: one decides, the other is told it's already decided", async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    const [a, b] = [await adminScope("moderator"), await adminScope("owner")];
    const out = await Promise.all([
      decide(a, item, "warn", "Misleading photos"),
      decide(b, item, "remove", "Prohibited item"),
    ]);
    expect(out.map((o) => o.outcome).sort()).toEqual(["already_decided", "ok"]);
    expect(
      await db().select().from(moderationActions).where(eq(moderationActions.itemId, item)),
    ).toHaveLength(1);
    expect(await activeStrikes(seller.id)).toBe(1);
  });

  it("the 3rd active strike suspends the seller exactly once, also when two decisions land together", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const first = await reportedListing(seller);
    expect((await decide(mod, first.item, "warn", "First warning")).suspended).toBe(false);
    const [x, y] = [await reportedListing(seller), await reportedListing(seller)];
    const out = await Promise.all([
      decide(mod, x.item, "warn", "Second warning"),
      decide(await adminScope("owner"), y.item, "remove", "Prohibited item"),
    ]);
    expect(out.map((o) => o.outcome)).toEqual(["ok", "ok"]);
    expect(out.filter((o) => o.suspended)).toHaveLength(1);
    expect(await activeStrikes(seller.id)).toBe(3);
    expect(await suspended(seller.id)).toMatchObject({ automatic: true });
  });

  it("suspend suspends at once; feedback remove clears the note; dismiss changes nothing and adds no strike", async () => {
    const seller = await customer();
    const sr = await report((await customer()).scope, "seller", seller.id, "harassment");
    const mod = await adminScope("moderator");
    expect(await decide(mod, sr.item_id!, "suspend", "Harassing buyers")).toMatchObject({
      outcome: "ok",
      suspended: true,
    });
    expect(await suspended(seller.id)).toMatchObject({ automatic: false });

    const shop = await makeShop({ status: "active" });
    const author = await customer();
    const m = await makeMembership(author.id, shop.id);
    const [fb] = await db()
      .insert(feedback)
      .values({
        shopId: shop.id,
        membershipId: m.id,
        stars: 1,
        note: "Abuse",
        idempotencyKey: newId(),
      })
      .returning();
    const staff = await makeUser();
    await makeStaff(shop.id, staff.id, "owner");
    const fr = await report(
      mintShopScope({ userId: staff.id, shopId: shop.id, role: "owner" }),
      "feedback",
      fb!.id,
      "abusive",
    );
    expect((await decide(mod, fr.item_id!, "remove", "Abusive language")).outcome).toBe("ok");
    const [after] = await db().select().from(feedback).where(eq(feedback.id, fb!.id));
    expect(after).toMatchObject({ note: null, stars: 1 });
    expect(await activeStrikes(author.id)).toBe(0);

    const other = await customer();
    const { listing: l, item } = await reportedListing(other);
    expect((await decide(mod, item, "dismiss", null)).outcome).toBe("ok");
    expect((await listingRow(l)).status).toBe("active");
    expect(await activeStrikes(other.id)).toBe(0);
  });
});

describe("[P4-04] suspension walls (D3, C-218)", () => {
  async function suspendedSeller() {
    const seller = await customer();
    const live = await createListing(seller);
    const sr = await report((await customer()).scope, "seller", seller.id, "scam");
    expect(
      (await decide(await adminScope("moderator"), sr.item_id!, "suspend", "Scam reports"))
        .suspended,
    ).toBe(true);
    return { seller, live };
  }

  it("a suspended seller's listings vanish from buyers at once; they can't create, edit or renew", async () => {
    const { seller, live } = await suspendedSeller();
    const buyer = await customer();
    expect(await rows(buyer.scope, sql`SELECT id FROM listings WHERE id = ${live}`)).toEqual([]);
    expect(
      (
        await rows<{ s: string | null }>(
          buyer.scope,
          sql`SELECT listing_public_state(${live}::uuid) AS s`,
        )
      )[0]!.s,
    ).toBeNull();
    expect((await pgError(() => createListing(seller))).constraint_name).toBe("listings_suspended");
    expect((await pgError(() => editListing(seller, live, "New title"))).constraint_name).toBe(
      "listings_suspended",
    );
    expect(
      (
        await pgError(() =>
          run(
            seller.scope,
            sql`UPDATE listings SET expires_at = now() + interval '30 days', version = version + 1
                WHERE id = ${live}`,
          ),
        )
      ).constraint_name,
    ).toBe("listings_suspended");
  });

  it("a suspended seller may still hide their number and end a listing", async () => {
    const { seller, live } = await suspendedSeller();
    await run(
      seller.scope,
      sql`UPDATE listings SET contact_phone_hidden = true WHERE id = ${live}`,
    );
    await run(
      seller.scope,
      sql`UPDATE listings SET status = 'ended', ended_at = now(), version = version + 1 WHERE id = ${live}`,
    );
    expect((await listingRow(live)).status).toBe("ended");
  });

  it("a suspended buyer can't reveal a number", async () => {
    const { seller } = await suspendedSeller();
    const other = await customer();
    const l = await createListing(other);
    const [r] = await rows<{ outcome: string }>(
      seller.scope,
      sql`SELECT outcome FROM listing_reveal(${l}::uuid, ${newId()}::uuid)`,
    );
    expect(r!.outcome).toBe("forbidden");
  });
});

describe("[P4-04] appeals (D4, D5)", () => {
  async function removed(role: "moderator" | "owner" = "moderator") {
    const seller = await customer();
    const { listing, item } = await reportedListing(seller);
    const mod = await makeUser();
    await makeAdmin(mod.id, role);
    const modScope = mintAdminScope({ userId: mod.id, role });
    const actionId = newId();
    expect((await decide(modScope, item, "remove", "Prohibited item", 1, actionId)).outcome).toBe(
      "ok",
    );
    return { seller, listing, item, actionId, modScope };
  }

  it("the seller appeals once within 30 days; nobody else can", async () => {
    const { seller, actionId } = await removed();
    expect(await appeal((await customer()).scope, actionId)).toBe("not_found");
    expect(await appeal(seller.scope, actionId)).toBe("ok");
    expect(await appeal(seller.scope, actionId)).toBe("repeat");
    expect(await pgCode(() => appeal(seller.scope, actionId, "x".repeat(1001)))).toBe(INVALID);
  });

  it("an appeal more than 30 days after the action is refused as expired", async () => {
    const seller = await customer();
    const [item] = await db()
      .insert(moderationItems)
      .values({
        kind: "listing",
        targetId: newId(),
        subjectUserId: seller.id,
        source: "report",
        status: "decided",
        openedAt: new Date(Date.now() - 40 * DAY),
        slaDueAt: new Date(Date.now() - 38 * DAY),
        decidedAt: new Date(Date.now() - 31 * DAY),
      })
      .returning();
    const [old] = await db()
      .insert(moderationActions)
      .values({
        itemId: item!.id,
        action: "warn",
        reason: "Old warning",
        createdAt: new Date(Date.now() - 31 * DAY),
      })
      .returning();
    expect(await appeal(seller.scope, old!.id)).toBe("expired");
  });

  it("a different moderator decides; a grant revokes the strike and restores a listing that hasn't expired", async () => {
    const { seller, listing, actionId, modScope } = await removed();
    await appeal(seller.scope, actionId);
    const [ap] = (await db().execute(
      sql`SELECT id FROM moderation_appeals WHERE action_id = ${actionId}`,
    )) as unknown as { id: string }[];
    expect((await appealDecide(modScope, ap!.id, true, null)).outcome).toBe("conflict");
    const other = await adminScope("owner");
    expect(await pgCode(() => appealDecide(other, ap!.id, false, null))).toBe(INVALID);
    expect(await appealDecide(other, ap!.id, true, null)).toMatchObject({
      outcome: "ok",
      restored: true,
    });
    expect((await listingRow(listing)).status).toBe("active");
    expect(await activeStrikes(seller.id)).toBe(0);
    expect((await appealDecide(other, ap!.id, true, null)).outcome).toBe("already_decided");
  });

  it("an appeal after the listing expired: a grant still revokes the strike, the listing stays removed (D4)", async () => {
    const { seller, listing, actionId } = await removed();
    // The removed listing's time runs out before the appeal (the owner connection, as the purge would see it).
    await db().execute(
      sql`UPDATE listings SET expires_at = now() - interval '1 day' WHERE id = ${listing}`,
    );
    expect(await appeal(seller.scope, actionId)).toBe("ok");
    const [ap] = (await db().execute(
      sql`SELECT id FROM moderation_appeals WHERE action_id = ${actionId}`,
    )) as unknown as { id: string }[];
    expect(await appealDecide(await adminScope("owner"), ap!.id, true, null)).toMatchObject({
      outcome: "ok",
      restored: false,
    });
    expect((await listingRow(listing)).status).toBe("removed");
    expect(await activeStrikes(seller.id)).toBe(0);
  });

  it("the sole active moderator may decide an appeal on their own action, recorded as such", async () => {
    // The platform always keeps an active Owner, so the sole decider is the last Owner: every other active
    // Owner/Moderator is made inactive for this test's span, then restored.
    const { seller, actionId, modScope } = await removed("owner");
    await appeal(seller.scope, actionId);
    const [ap] = (await db().execute(
      sql`SELECT id FROM moderation_appeals WHERE action_id = ${actionId}`,
    )) as unknown as { id: string }[];
    const others = (await db().execute(
      sql`UPDATE admin_members SET active = false
           WHERE active AND role IN ('owner', 'moderator') AND user_id <> ${modScope.userId}
       RETURNING user_id`,
    )) as unknown as { user_id: string }[];
    try {
      expect((await appealDecide(modScope, ap!.id, false, "The item is prohibited")).outcome).toBe(
        "ok",
      );
    } finally {
      for (const o of others)
        await db().execute(
          sql`UPDATE admin_members SET active = true WHERE user_id = ${o.user_id}`,
        );
    }
    const acts = await db()
      .select()
      .from(moderationActions)
      .where(
        sql`${moderationActions.action} = 'appeal_deny' AND ${moderationActions.actorId} = ${modScope.userId}`,
      );
    expect(acts.map((a) => a.soleModerator)).toEqual([true]);
  });

  it("a granted appeal lifts an automatic suspension once active strikes fall below 3", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const ids: string[] = [];
    for (const reason of ["One", "Two", "Three"]) {
      const { item } = await reportedListing(seller);
      const id = newId();
      await decide(mod, item, "warn", `Warning ${reason}`, 1, id);
      ids.push(id);
    }
    expect(await suspended(seller.id)).toMatchObject({ automatic: true });
    await appeal(seller.scope, ids[0]!);
    const [ap] = (await db().execute(
      sql`SELECT id FROM moderation_appeals WHERE action_id = ${ids[0]!}`,
    )) as unknown as { id: string }[];
    expect(await appealDecide(await adminScope("owner"), ap!.id, true, null)).toMatchObject({
      outcome: "ok",
      lifted: true,
    });
    expect(await suspended(seller.id)).toBeUndefined();
  });
});

describe("[P4-04] moderation invariants (P4-A close code review C1–C4)", () => {
  const appealId = async (actionId: string) => {
    const [ap] = (await db().execute(
      sql`SELECT id FROM moderation_appeals WHERE action_id = ${actionId}`,
    )) as unknown as { id: string }[];
    return ap!.id;
  };

  it("C1: a granted appeal doesn't restore a removed listing while the seller already has 3 live ones", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const { listing, item } = await reportedListing(seller);
    const actionId = newId();
    expect((await decide(mod, item, "remove", "Prohibited item", 1, actionId)).outcome).toBe("ok");
    for (let i = 0; i < 3; i++) await createListing(seller);
    expect(await appeal(seller.scope, actionId)).toBe("ok");
    expect(
      await appealDecide(await adminScope("owner"), await appealId(actionId), true, null),
    ).toMatchObject({
      outcome: "ok",
      restored: false,
    });
    expect((await listingRow(listing)).status).toBe("removed");
    expect(await activeStrikes(seller.id)).toBe(0); // the strike still goes
  });

  it("C1: with 2 other live listings the removed one is restored (the 3rd), its old held terms cleared", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const { listing, item } = await reportedListing(seller);
    const actionId = newId();
    await decide(mod, item, "remove", "Prohibited item", 1, actionId);
    for (let i = 0; i < 2; i++) await createListing(seller);
    // Terms the matcher once held it for go with the restore, as with an approval (re-review L3).
    await db().execute(
      sql`UPDATE listings SET held_terms = '{vape}'::text[] WHERE id = ${listing}`,
    );
    await appeal(seller.scope, actionId);
    expect(
      (await appealDecide(await adminScope("owner"), await appealId(actionId), true, null))
        .restored,
    ).toBe(true);
    expect(await listingRow(listing)).toMatchObject({ status: "active", heldTerms: null });
  });

  it("QA Q1: the seller reads a refused appeal's reason with their own action, and only then", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const { item } = await reportedListing(seller);
    const actionId = newId();
    await decide(mod, item, "remove", "Prohibited item", 1, actionId);
    const own = async () =>
      (
        await rows<{
          action_id: string;
          appeal_status: string | null;
          appeal_reason: string | null;
        }>(
          seller.scope,
          sql`SELECT action_id, appeal_status, appeal_reason FROM moderation_own_actions()`,
        )
      ).find((r) => r.action_id === actionId)!;
    expect(await own()).toMatchObject({ appeal_status: null, appeal_reason: null });
    await appeal(seller.scope, actionId);
    expect(await own()).toMatchObject({ appeal_status: "open", appeal_reason: null });
    await appealDecide(
      await adminScope("owner"),
      await appealId(actionId),
      false,
      "Still a vape kit",
    );
    expect(await own()).toMatchObject({
      appeal_status: "denied",
      appeal_reason: "Still a vape kit",
    });
  });

  it("C2: lifting a manual suspension that replaced an automatic one puts the automatic one back at 3 strikes", async () => {
    const seller = await customer();
    const mod = await adminScope("moderator");
    const items = [];
    for (let i = 0; i < 3; i++) items.push((await reportedListing(seller)).item);
    const sellerItem = await report((await customer()).scope, "seller", seller.id, "scam");
    expect(sellerItem.outcome).toBe("ok");
    for (const [i, it] of items.entries()) await decide(mod, it, "warn", `Warning ${String(i)}`);
    expect(await suspended(seller.id)).toMatchObject({ automatic: true });
    const manual = newId();
    expect(
      (await decide(mod, sellerItem.item_id!, "suspend", "Repeated scams", 1, manual)).outcome,
    ).toBe("ok");
    expect(await suspended(seller.id)).toMatchObject({ automatic: false, actionId: manual });
    expect(await appeal(seller.scope, manual)).toBe("ok");
    expect(
      await appealDecide(await adminScope("owner"), await appealId(manual), true, null),
    ).toMatchObject({
      outcome: "ok",
      lifted: false,
    });
    expect(await activeStrikes(seller.id)).toBe(3);
    expect(await suspended(seller.id)).toMatchObject({ automatic: true });
  });

  it("C3: warn or suspend on a held listing is refused as held; approve still works", async () => {
    const seller = await customer({ posted: 0 });
    const listing = await createListing(seller);
    expect((await listingRow(listing)).status).toBe("pending_review");
    const [item] = await itemOf("listing", listing);
    const mod = await adminScope("moderator");
    for (const action of ["warn", "suspend"]) {
      expect((await decide(mod, item!.id, action, "Not allowed here")).outcome).toBe("held");
    }
    expect((await itemOf("listing", listing))[0]!.status).toBe("open");
    expect(await activeStrikes(seller.id)).toBe(0);
    expect(await suspended(seller.id)).toBeUndefined();
    expect((await decide(mod, item!.id, "approve", null)).outcome).toBe("ok");
    expect((await listingRow(listing)).status).toBe("active");
  });

  it("C4: a held listing with no open item (made before 0129's trigger) gets one from 0130's backfill, once", async () => {
    const seller = await customer({ posted: 0 });
    const listing = newId();
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE listings DISABLE TRIGGER listings_enqueue`);
      await tx.execute(
        sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
              seller_type, expires_at)
            VALUES (${listing}, ${seller.id}, 'pending_review', 'Oak table', 'Solid oak.', 4500, 'home_furniture',
              'Leeds', 'private', now() + interval '30 days')`,
      );
      await tx.execute(sql`ALTER TABLE listings ENABLE TRIGGER listings_enqueue`);
    });
    expect(await itemOf("listing", listing)).toEqual([]);
    // The migration's own statements, as written (between its markers), run twice.
    const file = readFileSync(path.join("drizzle", "0130_p4_a_close_moderation.sql"), "utf8");
    const block = file.slice(file.indexOf("-- backfill:begin"), file.indexOf("-- backfill:end"));
    const statements = block
      .split("--> statement-breakpoint")
      .map((t) => t.replace(/^--.*$/gm, "").trim())
      .filter((t) => t !== "");
    expect(statements).toHaveLength(3);
    const backfill = () =>
      db().transaction(async (tx) => {
        for (const t of statements) await tx.execute(sql.raw(t));
      });
    await backfill();
    const items = await itemOf("listing", listing);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      status: "open",
      source: "new_seller",
      subjectUserId: seller.id,
    });
    await backfill();
    expect(await itemOf("listing", listing)).toHaveLength(1);
  });
});

describe("[P4-04] records: reads, append-only actions, retention, erasure (D9)", () => {
  it("admin Owner and Moderator read the queue; Support and customers don't; a customer reads their own reports", async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    const count = async (scope: Scope) =>
      (await rows(scope, sql`SELECT id FROM moderation_items WHERE id = ${item}`)).length;
    expect(await count(await adminScope("moderator"))).toBe(1);
    expect(await count(await adminScope("owner"))).toBe(1);
    expect(await count(await adminScope("support"))).toBe(0);
    expect(await count(seller.scope)).toBe(0);
    const reporter = await customer();
    await report(reporter.scope, "listing", (await reportedListing(seller)).listing, "scam");
    expect((await rows(reporter.scope, sql`SELECT id FROM moderation_reports`)).length).toBe(1);
    expect((await rows(seller.scope, sql`SELECT id FROM moderation_reports`)).length).toBe(0);
    expect(
      await pgCode(() =>
        run(reporter.scope, sql`INSERT INTO moderation_items (id) VALUES (${newId()})`),
      ),
    ).toBe(DENIED);
  });

  it("the seller sees actions against them with the reason, never the moderator", async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    await decide(await adminScope("moderator"), item, "warn", "Misleading photos");
    const got = await rows<Record<string, unknown>>(
      seller.scope,
      sql`SELECT * FROM moderation_own_actions()`,
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      action: "warn",
      reason: "Misleading photos",
      item_kind: "listing",
    });
    expect(Object.keys(got[0]!)).not.toContain("actor_id");
    expect(
      await pgCode(async () =>
        run(await adminScope("owner"), sql`SELECT * FROM moderation_own_actions()`),
      ),
    ).toBe(DENIED);
  });

  it("an action is never changed or deleted on its own; the worker purges an item only 2 years after its decision", async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    await decide(await adminScope("moderator"), item, "dismiss", null);
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE moderation_actions SET reason = 'x' WHERE item_id = ${item}`),
      ),
    ).toBe(DENIED);
    expect(
      await pgCode(() => db().execute(sql`DELETE FROM moderation_actions WHERE item_id = ${item}`)),
    ).toBe(DENIED);
    const worker = dbAs("system");
    expect(
      await pgCode(() => worker.execute(sql`DELETE FROM moderation_items WHERE id = ${item}`)),
    ).toBe(DENIED);
    await db().execute(
      sql`ALTER TABLE moderation_items DISABLE TRIGGER moderation_items_retention_guard`,
    );
    await db().execute(
      sql`ALTER TABLE moderation_actions DISABLE TRIGGER moderation_actions_guard`,
    );
    try {
      // [P5-14] Its action too: the two years run from the latest of them.
      await db().execute(
        sql`UPDATE moderation_actions SET created_at = now() - interval '2 years 1 day' WHERE item_id = ${item}`,
      );
      await db().execute(
        sql`UPDATE moderation_items SET decided_at = now() - interval '2 years 1 day' WHERE id = ${item}`,
      );
    } finally {
      await db().execute(
        sql`ALTER TABLE moderation_actions ENABLE TRIGGER moderation_actions_guard`,
      );
      await db().execute(
        sql`ALTER TABLE moderation_items ENABLE TRIGGER moderation_items_retention_guard`,
      );
    }
    await worker.execute(sql`DELETE FROM moderation_items WHERE id = ${item}`);
    expect(
      await db().select().from(moderationActions).where(eq(moderationActions.itemId, item)),
    ).toEqual([]);
  });

  it("erasure keeps the records without the person: reporter and seller ids go, strikes and suspension go", async () => {
    const seller = await customer();
    const reporter = await customer();
    const l = await createListing(seller);
    const r = await report(reporter.scope, "listing", l, "scam");
    await decide(await adminScope("moderator"), r.item_id!, "suspend", "Scam listing");
    const support = await adminScope("support");
    for (const who of [reporter.id, seller.id]) {
      const opened = await openCustomerDataRequest(support, {
        userId: who,
        kind: "deletion",
        ip: "203.0.113.42",
      });
      expect(
        await runCustomerEraseJob({ requestId: opened.request.id }, await adminScope("owner")),
      ).toMatchObject({
        erased: true,
      });
    }
    const [rep] = await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.id, r.report_id!));
    expect(rep).toMatchObject({ reporterId: null, reason: "scam" });
    const [itm] = await db()
      .select()
      .from(moderationItems)
      .where(eq(moderationItems.id, r.item_id!));
    expect(itm!.subjectUserId).toBeNull();
    expect(await activeStrikes(seller.id)).toBe(0);
    expect(await suspended(seller.id)).toBeUndefined();
    expect(
      await db().select().from(moderationActions).where(eq(moderationActions.itemId, r.item_id!)),
    ).toHaveLength(1);
  });

  /** A team member's report on their own shop's feedback; `profile` also makes them a customer. */
  async function teamReport(
    o: { role?: "owner" | "staff"; profile?: boolean; shopId?: string; userId?: string } = {},
  ) {
    const role = o.role ?? "staff";
    const shopId = o.shopId ?? (await makeShop({ status: "active" })).id;
    const userId = o.userId ?? (await makeUser({ password: null })).id;
    if (!o.userId) {
      await makeStaff(shopId, userId, role);
      if (o.profile) await makeCustomerProfile(userId);
    }
    const author = await customer();
    const m = await makeMembership(author.id, shopId);
    const [fb] = await db()
      .insert(feedback)
      .values({
        shopId,
        membershipId: m.id,
        stars: 1,
        note: "Rude words",
        idempotencyKey: newId(),
      })
      .returning();
    const got = await report(
      mintShopScope({ userId, shopId, role }),
      "feedback",
      fb!.id,
      "abusive",
      "Names a colleague",
    );
    expect(got.outcome).toBe("ok");
    return { userId, shopId, reportId: got.report_id!, itemId: got.item_id! };
  }
  const reportRow = async (id: string) =>
    (await db().select().from(moderationReports).where(eq(moderationReports.id, id)))[0]!;
  /** Support opens the request, an admin owner erases (a team account can't delete itself); `before` runs in between. */
  async function eraseAccount(userId: string, before?: () => Promise<unknown>) {
    const opened = await openCustomerDataRequest(await adminScope("support"), {
      userId,
      kind: "deletion",
      ip: "203.0.113.42",
    });
    await before?.();
    return runCustomerEraseJob({ requestId: opened.request.id }, await adminScope("owner"));
  }

  it("[P5-14] erasure cuts a team reporter's id when they have no customer profile: every report, nothing else", async () => {
    const first = await teamReport();
    const second = await teamReport({ userId: first.userId, shopId: first.shopId });
    const colleague = await teamReport({ shopId: first.shopId, role: "owner" });
    // One already decided, one still open.
    await decide(await adminScope("moderator"), first.itemId, "dismiss", null);
    const before = await Promise.all([first, second].map((r) => reportRow(r.reportId)));
    expect(before.map((r) => [r.reporterId, r.status])).toEqual([
      [first.userId, "dismissed"],
      [first.userId, "open"],
    ]);

    expect(await eraseAccount(first.userId)).toMatchObject({ erased: true });
    for (const was of before) expect(await reportRow(was.id)).toEqual({ ...was, reporterId: null });
    expect(await reportRow(colleague.reportId)).toMatchObject({ reporterId: colleague.userId });
  });

  it("[P5-14] an owner's id is cut too, with a customer profile or without", async () => {
    for (const profile of [false, true]) {
      const r = await teamReport({ role: "owner", profile });
      await makeStaff(r.shopId, (await makeUser()).id, "owner"); // not the sole owner
      expect(await eraseAccount(r.userId)).toMatchObject({ erased: true });
      expect(await reportRow(r.reportId)).toMatchObject({
        reporterId: null,
        reporterShopId: r.shopId,
        reason: "abusive",
        details: "Names a colleague",
        itemId: r.itemId,
      });
    }
  });

  it("[P5-14] a refused erasure (the shop's only owner by then) cuts nothing", async () => {
    const r = await teamReport({ role: "owner" });
    const partner = await makeStaff(r.shopId, (await makeUser()).id, "owner");
    expect(
      await eraseAccount(r.userId, () =>
        db().delete(shopStaff).where(eq(shopStaff.id, partner.id)),
      ),
    ).toMatchObject({ refused: "sole_owner" });
    expect(await reportRow(r.reportId)).toMatchObject({ reporterId: r.userId });
  });

  it("[P5-14] the migration's backfill cuts the ids past erasures left, once, and nobody else's", async () => {
    const left = await teamReport();
    const live = await teamReport();
    // An account erased before the trigger existed.
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE users DISABLE TRIGGER users_erase_moderation_reports`);
      await tx.update(users).set({ erasedAt: new Date() }).where(eq(users.id, left.userId));
      await tx.execute(sql`ALTER TABLE users ENABLE TRIGGER users_erase_moderation_reports`);
    });
    const was = await reportRow(left.reportId);
    expect(was.reporterId).toBe(left.userId);

    const name = readdirSync("drizzle").find((f) => f.endsWith("_p5_14_erase_team_reporter.sql"));
    const file = readFileSync(path.join("drizzle", name!), "utf8");
    const statements = file
      .slice(file.indexOf("-- backfill:begin"), file.indexOf("-- backfill:end"))
      .split("--> statement-breakpoint")
      .map((t) => t.replace(/^--.*$/gm, "").trim())
      .filter((t) => t !== "");
    expect(statements).toHaveLength(3);
    const backfill = () =>
      db().transaction(async (tx) => {
        await tx.execute(sql.raw(statements[0]!));
        const cut = (await tx.execute(
          sql.raw(`${statements[1]!.replace(/;$/, "")} RETURNING r.reporter_id`),
        )) as unknown as unknown[];
        await tx.execute(sql.raw(statements[2]!));
        return cut.length;
      });
    expect(await backfill()).toBe(1);
    expect(await reportRow(left.reportId)).toEqual({ ...was, reporterId: null });
    expect(await reportRow(live.reportId)).toMatchObject({ reporterId: live.userId });
    expect(await backfill()).toBe(0);
  });

  it('[P5-06] erasure keeps the seller\'s appeal record but replaces its words with "[erased]" (COMPLIANCE §2.6)', async () => {
    const seller = await customer();
    const { item } = await reportedListing(seller);
    const actionId = newId();
    expect(
      (await decide(await adminScope("moderator"), item, "remove", "Prohibited item", 1, actionId))
        .outcome,
    ).toBe("ok");
    expect(await appeal(seller.scope, actionId, "It was my own old phone, not stolen.")).toBe("ok");
    const opened = await openCustomerDataRequest(await adminScope("support"), {
      userId: seller.id,
      kind: "deletion",
      ip: "203.0.113.42",
    });
    expect(
      await runCustomerEraseJob({ requestId: opened.request.id }, await adminScope("owner")),
    ).toMatchObject({ erased: true });
    const kept = (await db().execute(
      sql`SELECT seller_id, text FROM moderation_appeals WHERE action_id = ${actionId}`,
    )) as unknown as { seller_id: string | null; text: string }[];
    expect(kept).toEqual([{ seller_id: null, text: "[erased]" }]);
  });
});

describe("[P5-14] a report and an erasure at the same moment (migration 0176)", () => {
  /** Waits until a backend of this database waits on a lock (2 s at most). */
  async function someoneWaits(): Promise<boolean> {
    for (let i = 0; i < 200; i += 1) {
      const [r] = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((r?.n ?? 0) > 0) return true;
      await new Promise((res) => setTimeout(res, 10));
    }
    return false;
  }

  /** The erasure job's transaction, held open after customer_erase, while `meanwhile` runs; then it commits. */
  async function whileErasing<T>(userId: string, meanwhile: () => Promise<T>): Promise<T> {
    const opened = await openCustomerDataRequest(await adminScope("support"), {
      userId,
      kind: "deletion",
      ip: "203.0.113.42",
    });
    const system = systemScope("test: erasure held during a report");
    let release = () => {};
    const gate = new Promise<void>((res) => (release = res));
    let started = () => {};
    const ready = new Promise<void>((res) => (started = res));
    const erasing = transaction(system, async (tx) => {
      const out = await eraseCustomerRow(system, tx, opened.request.id);
      started();
      await gate;
      return out;
    });
    await Promise.race([ready, erasing]);
    const other = meanwhile();
    expect(await someoneWaits()).toBe(true);
    release();
    expect(await erasing).toMatchObject({ outcome: "erased" });
    return other;
  }

  const itemsFor = (target: string) =>
    db().select().from(moderationItems).where(eq(moderationItems.targetId, target));

  it("the reporter is erased first: the report waits, is refused, and nothing is stored", async () => {
    const seller = await customer();
    const reporter = await customer();
    const l = await createListing(seller);
    const got = await whileErasing(reporter.id, () => report(reporter.scope, "listing", l, "scam"));
    expect(got).toEqual({ outcome: "gone", report_id: null, item_id: null });
    expect(await itemsFor(l)).toEqual([]);
  });

  it("the reported person is erased first: a report on their listing, on them or on their feedback is refused", async () => {
    for (const kind of ["listing", "seller", "feedback"] as const) {
      const person = await customer();
      const reporter = await customer();
      let scope = reporter.scope;
      let target = person.id;
      if (kind === "listing") target = await createListing(person);
      if (kind === "feedback") {
        const shop = await makeShop({ status: "active" });
        await makeStaff(shop.id, reporter.id, "staff");
        scope = mintShopScope({ userId: reporter.id, shopId: shop.id, role: "staff" });
        const m = await makeMembership(person.id, shop.id);
        target = newId();
        await db().insert(feedback).values({
          id: target,
          shopId: shop.id,
          membershipId: m.id,
          stars: 1,
          note: "Rude words",
          idempotencyKey: newId(),
        });
      }
      const got = await whileErasing(person.id, () =>
        report(scope, kind, target, kind === "feedback" ? "abusive" : "scam"),
      );
      expect([kind, got]).toEqual([kind, { outcome: "gone", report_id: null, item_id: null }]);
      expect(await itemsFor(target)).toEqual([]);
    }
  });

  it("a moderator opens an item on sight while the person is erased: it waits, is refused, and nothing is stored", async () => {
    for (const kind of ["listing", "seller"] as const) {
      const person = await customer();
      const listing = await createListing(person);
      const [seller] = await db()
        .select({ code: marketplaceSellers.sellerCode })
        .from(marketplaceSellers)
        .where(eq(marketplaceSellers.userId, person.id));
      const moderator = await adminScope("moderator");
      const got = await whileErasing(person.id, () =>
        withScope(moderator, (q) =>
          q.execute<{ outcome: string; item_id: string | null }>(
            sql`SELECT outcome, item_id FROM public.moderation_open_on_sight(${kind},
                  ${kind === "listing" ? listing : null}::uuid,
                  ${kind === "seller" ? (seller?.code ?? "") : null}, ${newId()}::uuid)`,
          ),
        ),
      );
      // What each answers once the erasure is done: the listing is removed, the seller's code is unknown.
      const outcome = kind === "listing" ? "gone" : "not_found";
      expect([kind, [...got]]).toEqual([kind, [{ outcome, item_id: null }]]);
      expect(await itemsFor(kind === "listing" ? listing : person.id)).toEqual([]);
    }
  });
});
