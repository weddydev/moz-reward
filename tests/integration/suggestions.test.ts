import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { DEFAULT_TEMPLATES } from "@/lib/suggestions";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  feedback,
  memberships,
  notifications,
  offers,
  privateOfferFlags,
  privateOffers,
  shops,
  suggestions,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { recordConsentChange } from "@/server/repos/consents";
import { readDsarData } from "@/server/repos/dsar";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { deliverPrivateOffer } from "@/server/services/private-offers";
import { runRetention } from "@/server/services/retention-job";
import {
  listOpenSuggestions,
  loadSuggestionsInbox,
  loadSuggestionsPreview,
  saveSuggestionSettings,
  sendSuggestion,
  skipSuggestion,
} from "@/server/services/suggestions";
import {
  createBirthdaySuggestions,
  createWinbackSuggestions,
} from "@/server/services/suggestions-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-10 step A: the Suggestions inbox's jobs, services and walls (PRODUCT §10, §14; COMPLIANCE §1, §3; migration 0098).
 * The jobs run for one shop (`{ shopId }`) with an injected clock; decisions are stamped with the database's now, so
 * the clocks that matter for the 60-day rule are near real time.
 */
const SYSTEM = systemScope("suggestion tests");
const IP = "203.0.113.70";
const DAY = 86_400_000;
const daysAgo = (n: number, from = Date.now()): Date => new Date(from - n * DAY);
const daysOn = (n: number, from = Date.now()): Date => new Date(from + n * DAY);

/** London calendar date `n` days from now (YYYY-MM-DD). */
const londonDay = (n: number): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(daysOn(n));
const dayMonth = (iso: string): { birthdayDay: number; birthdayMonth: number } => ({
  birthdayMonth: Number(iso.slice(5, 7)),
  birthdayDay: Number(iso.slice(8, 10)),
});

type Over = Partial<typeof memberships.$inferInsert> & {
  birthday?: { birthdayDay: number; birthdayMonth: number } | null;
};

/** A member who accepts marketing (birthday 7 days ahead), unless `over` says otherwise. */
async function member(shopId: string, { birthday = dayMonth(londonDay(7)), ...over }: Over = {}) {
  const u = await makeUser();
  await makeCustomerProfile(u.id, birthday ?? {});
  const m = await makeMembership(u.id, shopId, { marketingOptIn: true, ...over });
  return { userId: u.id, membershipId: m.id };
}

async function team(shopId: string, role: "owner" | "staff" = "owner") {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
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

const ofMember = (membershipId: string, kind?: "birthday" | "winback") =>
  db()
    .select()
    .from(suggestions)
    .where(
      and(
        eq(suggestions.membershipId, membershipId),
        kind ? eq(suggestions.kind, kind) : undefined,
      ),
    );
const one = async (membershipId: string, kind?: "birthday" | "winback") => {
  const rows = await ofMember(membershipId, kind);
  expect(rows).toHaveLength(1);
  const [row] = rows;
  if (!row) throw new Error("no suggestion");
  return row;
};
const birthdays = (shopId: string, now = new Date()) =>
  createBirthdaySuggestions(SYSTEM, now, { shopId });
const winbacks = (shopId: string, now = new Date()) =>
  createWinbackSuggestions(SYSTEM, now, { shopId });
const notices = (userId: string) =>
  db()
    .select()
    .from(notifications)
    // P3-07: a suggestion's offer is its own type (birthday_offer / winback_offer, category "rewards").
    .where(
      and(
        eq(notifications.userId, userId),
        inArray(notifications.type, ["birthday_offer", "winback_offer"]),
      ),
    );

/** The owner sends, then the private offer job delivers (as the worker runs it). */
async function send(
  owner: Awaited<ReturnType<typeof team>>,
  suggestionId: string,
  edit: Parameters<typeof sendSuggestion>[1]["edit"] = null,
) {
  const out = await transaction(owner, (tx) =>
    sendSuggestion(owner, { suggestionId, edit, ip: IP }, tx),
  );
  if (out.status === "sent")
    await deliverPrivateOffer(SYSTEM, { offerId: out.offerId, shopId: owner.shopId });
  return out;
}
const skip = (owner: Awaited<ReturnType<typeof team>>, suggestionId: string) =>
  transaction(owner, (tx) => skipSuggestion(owner, { suggestionId, ip: IP }, tx));

describe("[P3-10] birthday job", () => {
  it("drafts one treat 7 days ahead for each opted-in, unmuted member with a birthday; a re-run adds none", async () => {
    const shop = await makeShop();
    const yes = await member(shop.id);
    const soon = await member(shop.id, { birthday: dayMonth(londonDay(3)) });
    const none = [
      await member(shop.id, { birthday: null }),
      await member(shop.id, { marketingOptIn: false }),
      await member(shop.id, { marketingOptIn: null }),
      await member(shop.id, { muted: true }),
      await member(shop.id, { leftAt: daysAgo(1) }),
      await member(shop.id, { birthday: dayMonth(londonDay(8)) }),
      await member(shop.id, { birthday: dayMonth(londonDay(0)) }),
    ];
    const erased = await member(shop.id);
    await db().execute(
      sql`UPDATE customer_profiles SET erased_at = now() WHERE user_id = ${erased.userId}::uuid`,
    );

    const first = await birthdays(shop.id);
    expect(first).toMatchObject({ shops: 1, created: 2 });
    const s = await one(yes.membershipId);
    expect(s).toMatchObject({
      kind: "birthday",
      cycle: londonDay(7),
      status: "open",
      title: DEFAULT_TEMPLATES.birthday.title,
      validDays: DEFAULT_TEMPLATES.birthday.validDays,
      offerId: null,
    });
    // Expires when the birthday is over (00:00 UK the day after).
    const end = s.expiresAt?.getTime() ?? 0;
    expect(end).toBeGreaterThan(daysOn(7).getTime());
    expect(end).toBeLessThanOrEqual(daysOn(9).getTime());
    expect((await one(soon.membershipId)).cycle).toBe(londonDay(3));
    for (const m of [...none, erased]) expect(await ofMember(m.membershipId)).toEqual([]);

    expect(await birthdays(shop.id)).toMatchObject({ created: 0 });
    // Tomorrow's run reaches the 8-days-ahead birthday; the drafts already made aren't made again.
    expect(await birthdays(shop.id, daysOn(1))).toMatchObject({ created: 1 });
    expect(await ofMember(yes.membershipId)).toHaveLength(1);
    expect(await ofMember(soon.membershipId)).toHaveLength(1);
    // Nothing sends by itself.
    expect(await notices(yes.userId)).toEqual([]);
    expect(await db().select().from(offers).where(eq(offers.shopId, shop.id))).toEqual([]);
  });

  it("a 29 Feb birthday is drafted for 28 Feb in a year without one", async () => {
    const shop = await makeShop();
    const leapling = await member(shop.id, { birthday: { birthdayDay: 29, birthdayMonth: 2 } });
    // 06:00 UK on 21 Feb 2027 (GMT): 28 Feb is 7 days ahead.
    await birthdays(shop.id, new Date("2027-02-21T06:00:00Z"));
    expect(await one(leapling.membershipId)).toMatchObject({ cycle: "2027-02-28" });
  });

  it("runs the same on a clock-change day (06:00 UK on 25 Oct 2026)", async () => {
    const shop = await makeShop();
    const m = await member(shop.id, { birthday: { birthdayDay: 1, birthdayMonth: 11 } });
    await birthdays(shop.id, new Date("2026-10-25T06:00:00Z"));
    expect(await one(m.membershipId)).toMatchObject({
      cycle: "2026-11-01",
      expiresAt: new Date("2026-11-02T00:00:00Z"),
    });
  });

  it("a member at two shops gets one draft per shop", async () => {
    const [a, b] = await Promise.all([makeShop(), makeShop()]);
    const m = await member(a.id);
    const second = await makeMembership(m.userId, b.id, { marketingOptIn: true });
    await birthdays(a.id);
    await birthdays(b.id);
    await birthdays(a.id);
    expect(await ofMember(m.membershipId)).toHaveLength(1);
    expect(await ofMember(second.id)).toHaveLength(1);
  });

  it("expires an open birthday draft after the birthday", async () => {
    const shop = await makeShop();
    const m = await member(shop.id, { birthday: dayMonth(londonDay(1)) });
    await birthdays(shop.id);
    const res = await birthdays(shop.id, daysOn(3));
    expect(res.expired).toBeGreaterThanOrEqual(1);
    expect(await one(m.membershipId)).toMatchObject({ status: "expired" });
  });

  it("a restricted, suspended or closed shop gets no drafts", async () => {
    for (const status of ["restricted", "suspended", "closed"] as const) {
      const shop = await makeShop({
        status,
        ...(status === "closed" ? { closedAt: new Date() } : {}),
      });
      const m = await member(shop.id);
      await birthdays(shop.id);
      expect(await ofMember(m.membershipId), status).toEqual([]);
    }
  });
});

describe("[P3-10] win-back job", () => {
  it("drafts for members past the threshold (default 60 London days), once per cycle", async () => {
    const shop = await makeShop();
    const lapsed = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(61) });
    const joinedOnly = await member(shop.id, { birthday: null, joinedAt: daysAgo(70) });
    const recent = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(58) });
    const optedOut = await member(shop.id, {
      birthday: null,
      lastVisitAt: daysAgo(90),
      marketingOptIn: false,
    });
    const res = await winbacks(shop.id);
    expect(res.created).toBe(2);
    expect(await one(lapsed.membershipId)).toMatchObject({
      kind: "winback",
      status: "open",
      expiresAt: null,
      title: DEFAULT_TEMPLATES.winback.title,
    });
    expect(await ofMember(joinedOnly.membershipId)).toHaveLength(1);
    for (const m of [recent, optedOut]) expect(await ofMember(m.membershipId)).toEqual([]);
    expect(await winbacks(shop.id)).toMatchObject({ created: 0 });
    // Five days on, the 58-day member is due too; the open drafts aren't made again.
    expect(await winbacks(shop.id, daysOn(5))).toMatchObject({ created: 1 });
    expect(await ofMember(lapsed.membershipId)).toHaveLength(1);
    expect(await ofMember(joinedOnly.membershipId)).toHaveLength(1);
  });

  it("is withdrawn once the member visits", async () => {
    const shop = await makeShop();
    const m = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(61) });
    await winbacks(shop.id);
    await db()
      .update(memberships)
      .set({ lastVisitAt: new Date() })
      .where(eq(memberships.id, m.membershipId));
    const res = await winbacks(shop.id);
    expect(res.withdrawn).toBe(1);
    expect(await one(m.membershipId)).toMatchObject({ status: "withdrawn" });
  });

  it("a threshold changed from 90 to 30 is used by the next run", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(45) });
    const save = (winbackDays: 30 | 60 | 90) =>
      transaction(owner, (tx) =>
        saveSuggestionSettings(
          owner,
          { winbackDays, templates: { birthday: null, winback: null }, ip: IP },
          tx,
        ),
      );
    await save(90);
    await winbacks(shop.id);
    expect(await ofMember(m.membershipId)).toEqual([]);
    await save(30);
    await winbacks(shop.id);
    expect(await ofMember(m.membershipId)).toHaveLength(1);
  });

  it("a skipped win-back doesn't come back for 60 days, even after a visit and a new lapse", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(61) });
    await winbacks(shop.id);
    const first = await one(m.membershipId);
    await skip(owner, first.id);
    await winbacks(shop.id, daysOn(1));
    expect(await ofMember(m.membershipId)).toHaveLength(1);

    // A visit 40 days ago starts a new cycle; with a 30-day threshold it's due, but the skip still counts.
    await db()
      .update(memberships)
      .set({ lastVisitAt: daysAgo(40) })
      .where(eq(memberships.id, m.membershipId));
    await transaction(owner, (tx) =>
      saveSuggestionSettings(
        owner,
        { winbackDays: 30, templates: { birthday: null, winback: null }, ip: IP },
        tx,
      ),
    );
    await winbacks(shop.id);
    expect(await ofMember(m.membershipId)).toHaveLength(1);
    await winbacks(shop.id, daysOn(59));
    expect(await ofMember(m.membershipId)).toHaveLength(1);
    await winbacks(shop.id, daysOn(61));
    expect(await ofMember(m.membershipId)).toHaveLength(2);
  });
});

describe("[P3-10] Send, Edit and send, Skip", () => {
  it("Send goes through the private-offer path: one offer to that member, delivered by the job", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id);
    await birthdays(shop.id);
    const s = await one(m.membershipId);
    const out = await send(owner, s.id);
    expect(out).toMatchObject({ status: "sent" });
    const sent = await one(m.membershipId);
    expect(sent).toMatchObject({
      status: "sent",
      offerId: out.status === "sent" ? out.offerId : "",
    });
    const [offer] = await db()
      .select()
      .from(offers)
      .where(eq(offers.id, sent.offerId ?? ""));
    expect(offer).toMatchObject({
      shopId: shop.id,
      title: DEFAULT_TEMPLATES.birthday.title,
      status: "live",
    });
    expect(String(offer?.audience)).toBe("private");
    expect(await notices(m.userId)).toHaveLength(1);
    // Decided once.
    expect((await appError(() => send(owner, s.id))).code).toBe("CONFLICT");
    expect((await appError(() => skip(owner, s.id))).code).toBe("CONFLICT");
  });

  it("Edit and send sends the edited draft and keeps it on the suggestion", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id);
    await birthdays(shop.id);
    const s = await one(m.membershipId);
    const edit = {
      title: "Cake on us",
      description: "A slice of cake.",
      terms: "One per visit.",
      validDays: 3,
    };
    const out = await send(owner, s.id, edit);
    expect(out.status).toBe("sent");
    expect(await one(m.membershipId)).toMatchObject({ ...edit, status: "sent" });
    const [offer] = await db()
      .select()
      .from(offers)
      .where(eq(offers.id, out.status === "sent" ? out.offerId : ""));
    expect(offer).toMatchObject({ title: "Cake on us", terms: "One per visit." });
  });

  it("a member who opted out or muted after the draft was made gets nothing; the draft is closed unsent", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const out = await member(shop.id);
    const muted = await member(shop.id);
    await birthdays(shop.id);
    const customer = mintCustomerScope({ userId: out.userId });
    await transaction(customer, async (tx) => {
      await withScope(
        customer,
        (q) =>
          q
            .update(memberships)
            .set({ marketingOptIn: false })
            .where(eq(memberships.id, out.membershipId)),
        tx,
      );
      await recordConsentChange(
        customer,
        {
          membershipId: out.membershipId,
          shopId: shop.id,
          optedIn: false,
          source: "settings",
          shopName: shop.name,
        },
        tx,
      );
    });
    await db()
      .update(memberships)
      .set({ muted: true })
      .where(eq(memberships.id, muted.membershipId));
    for (const m of [out, muted]) {
      const s = await one(m.membershipId);
      expect(await send(owner, s.id)).toMatchObject({ status: "not_sent" });
      expect(await one(m.membershipId)).toMatchObject({ status: "not_sent", offerId: null });
      expect(await notices(m.userId)).toEqual([]);
    }
    expect(await db().select().from(offers).where(eq(offers.shopId, shop.id))).toEqual([]);
  });

  it("a send to a member who left feedback in the last 14 days is flagged for moderation (and still sends)", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id);
    await db().insert(feedback).values({
      id: newId(),
      shopId: shop.id,
      membershipId: m.membershipId,
      stars: 2,
      note: "Cold tea.",
      idempotencyKey: newId(),
    });
    await birthdays(shop.id);
    const out = await send(owner, (await one(m.membershipId)).id);
    expect(out.status).toBe("sent");
    const flags = await db()
      .select()
      .from(privateOfferFlags)
      .where(eq(privateOfferFlags.membershipId, m.membershipId));
    expect(flags).toHaveLength(1);
    expect(await notices(m.userId)).toHaveLength(1);
  });

  it("a restricted shop's Send is refused (offer-create); its Skip too (read-only dashboard)", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id);
    await birthdays(shop.id);
    const s = await one(m.membershipId);
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    expect((await appError(() => send(owner, s.id))).code).toBe("PLAN_RESTRICTED");
    expect((await appError(() => skip(owner, s.id))).code).toBe("PLAN_RESTRICTED");
    expect(await one(m.membershipId)).toMatchObject({ status: "open" });
  });

  it("a skipped birthday doesn't come back that year", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const m = await member(shop.id, { birthday: dayMonth(londonDay(5)) });
    await birthdays(shop.id);
    await skip(owner, (await one(m.membershipId)).id);
    await birthdays(shop.id);
    await birthdays(shop.id, daysOn(2));
    expect(await one(m.membershipId)).toMatchObject({ status: "skipped" });
    expect(
      await db().select().from(privateOffers).where(eq(privateOffers.membershipId, m.membershipId)),
    ).toEqual([]);
  });

  it("a template edit is used by new drafts only; drafts already in the inbox keep theirs", async () => {
    const shop = await makeShop();
    const owner = await team(shop.id);
    const before = await member(shop.id);
    await birthdays(shop.id);
    const template = {
      title: "Cake on us",
      description: "A slice for your birthday.",
      terms: null,
      validDays: 7,
    };
    await transaction(owner, (tx) =>
      saveSuggestionSettings(
        owner,
        { winbackDays: 60, templates: { birthday: template, winback: null }, ip: IP },
        tx,
      ),
    );
    const after = await member(shop.id);
    await birthdays(shop.id);
    expect(await one(before.membershipId)).toMatchObject({
      title: DEFAULT_TEMPLATES.birthday.title,
    });
    expect(await one(after.membershipId)).toMatchObject({ title: "Cake on us", validDays: 7 });
  });
});

describe("[P3-10] walls", () => {
  it("staff read the inbox but can't send or skip; another shop's owner sees nothing", async () => {
    const [shop, other] = await Promise.all([makeShop(), makeShop()]);
    const [owner, staff, otherOwner] = await Promise.all([
      team(shop.id),
      team(shop.id, "staff"),
      team(other.id),
    ]);
    const m = await member(shop.id);
    await birthdays(shop.id);
    const s = await one(m.membershipId);
    expect((await listOpenSuggestions(staff)).map((r) => r.id)).toContain(s.id);
    expect((await appError(() => send(staff, s.id))).code).toBe("FORBIDDEN");
    expect((await appError(() => skip(staff, s.id))).code).toBe("FORBIDDEN");
    expect((await listOpenSuggestions(otherOwner)).map((r) => r.id)).not.toContain(s.id);
    expect((await appError(() => send(otherOwner, s.id))).code).toBe("NOT_FOUND");
    expect((await appError(() => skip(otherOwner, s.id))).code).toBe("NOT_FOUND");
    expect(await one(m.membershipId)).toMatchObject({ status: "open" });
    expect(owner.role).toBe("owner");
  });

  it("RLS: staff and another shop can't change a suggestion even with an unfiltered update; nobody inserts", async () => {
    const [shop, other] = await Promise.all([makeShop(), makeShop()]);
    const [staff, otherOwner, owner] = await Promise.all([
      team(shop.id, "staff"),
      team(other.id),
      team(shop.id),
    ]);
    const m = await member(shop.id);
    await birthdays(shop.id);
    const s = await one(m.membershipId);
    for (const scope of [staff, otherOwner]) {
      const changed = await transaction(scope, (tx) =>
        withScope(
          scope,
          (q) =>
            q.execute(
              sql`UPDATE suggestions SET status = 'skipped', decided_at = now() RETURNING id`,
            ),
          tx,
        ),
      );
      expect([...changed]).toEqual([]);
    }
    // The owner's web role can't make one, nor reopen or re-edit a decided one.
    const insert = transaction(owner, (tx) =>
      withScope(
        owner,
        (q) =>
          q.insert(suggestions).values({
            shopId: shop.id,
            membershipId: m.membershipId,
            kind: "winback",
            cycle: "2026-01-01",
            title: "x",
            description: "y",
            validDays: 3,
          }),
        tx,
      ),
    );
    await expect(insert).rejects.toThrow();
    await skip(owner, s.id);
    const reopen = transaction(owner, (tx) =>
      withScope(
        owner,
        (q) => q.update(suggestions).set({ title: "Changed" }).where(eq(suggestions.id, s.id)),
        tx,
      ),
    );
    await expect(reopen).rejects.toThrow();
    expect(await one(m.membershipId)).toMatchObject({ status: "skipped" });
  });
});

describe("[P3-10] the inbox page and Overview's preview (step B)", () => {
  it("lists open drafts with the member's name and ID, decided ones latest first; staff read the same; counts per kind", async () => {
    const [shop, other] = await Promise.all([makeShop(), makeShop()]);
    const [owner, staff, otherOwner] = await Promise.all([
      team(shop.id),
      team(shop.id, "staff"),
      team(other.id),
    ]);
    const soon = await member(shop.id, { birthday: dayMonth(londonDay(2)) });
    const later = await member(shop.id, { birthday: dayMonth(londonDay(6)) });
    const lapsed = await member(shop.id, { birthday: null, lastVisitAt: daysAgo(80) });
    const skipped = await member(shop.id, { birthday: dayMonth(londonDay(4)) });
    await member(other.id);
    await birthdays(shop.id);
    await winbacks(shop.id);
    await birthdays(other.id);
    await skip(owner, (await one(skipped.membershipId)).id);
    const sent = await send(owner, (await one(soon.membershipId)).id);
    expect(sent.status).toBe("sent");

    const inbox = await loadSuggestionsInbox(staff);
    expect(inbox.open.map((r) => r.membershipId).sort()).toEqual(
      [later.membershipId, lapsed.membershipId].sort(),
    );
    const named = inbox.open.find((r) => r.membershipId === later.membershipId);
    expect(named?.member?.name).toBe("Aisha Khan");
    expect(named?.member?.memberId).toEqual(expect.any(String));
    expect(inbox.open.find((r) => r.kind === "winback")?.lastVisitAt).toBeInstanceOf(Date);
    // Latest decision first: the send came after the skip.
    expect(inbox.recent.map((r) => [r.membershipId, r.status])).toEqual([
      [soon.membershipId, "sent"],
      [skipped.membershipId, "skipped"],
    ]);
    expect(inbox.settings.winbackDays).toBe(60);
    expect(await loadSuggestionsPreview(owner)).toEqual({
      counts: { birthday: 1, winback: 1 },
      winbackDays: 60,
    });
    // Another shop sees only its own.
    const theirs = await loadSuggestionsInbox(otherOwner);
    expect(theirs.open).toHaveLength(1);
    expect(theirs.recent).toHaveLength(0);
    expect((await loadSuggestionsPreview(otherOwner)).counts).toEqual({ birthday: 1, winback: 0 });
  });
});

describe("[P3-10] the customer's data rights", () => {
  it("erasure deletes the customer's suggestions; the DSAR export lists them", async () => {
    const shop = await makeShop();
    const m = await member(shop.id);
    await birthdays(shop.id);
    const data = await readDsarData(SYSTEM, m.userId, () => "");
    expect(data.suggestions).toEqual([
      expect.objectContaining({ kind: "birthday", for_date: londonDay(7), status: "open" }),
    ]);

    const u = await makeUser();
    await makeAdmin(u.id, "owner");
    const admin = mintAdminScope({ userId: u.id, role: "owner" });
    const opened = await openCustomerDataRequest(admin, {
      userId: m.userId,
      kind: "deletion",
      ip: IP,
    });
    await runCustomerEraseJob({ requestId: opened.request.id }, admin);
    expect(await ofMember(m.membershipId)).toEqual([]);
  });

  it("retention deletes a suggestion 12 months after it was made; the worker can't sooner", async () => {
    const shop = await makeShop();
    const m = await member(shop.id, { birthday: null });
    const row = async (createdAt: Date, cycle: string): Promise<string> => {
      const id = newId();
      await db().insert(suggestions).values({
        id,
        shopId: shop.id,
        membershipId: m.membershipId,
        kind: "winback",
        cycle,
        title: "We've missed you",
        description: "Come back soon.",
        validDays: 7,
        createdAt,
      });
      return id;
    };
    const gone = await row(daysAgo(366), "2025-01-01");
    const stays = await row(daysAgo(364), "2025-02-01");
    await expect(
      dbAs("system").execute(sql`DELETE FROM suggestions WHERE id = ${stays}::uuid`),
    ).rejects.toThrow();
    const result = await runRetention(SYSTEM);
    expect(result.suggestions).toBeGreaterThanOrEqual(1);
    const left = (await ofMember(m.membershipId)).map((r) => r.id);
    expect(left).toEqual([stays]);
    expect(left).not.toContain(gone);
  });
});
