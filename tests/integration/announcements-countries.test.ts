import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { scheduleAnnouncementInput } from "@/features/announcements/input";
import type { CountryCode } from "@/lib/countries";
import { mintShopScope, systemScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { announcements, notifications } from "@/server/db/schema";
import { fakePushSink } from "@/server/integrations/push";
import { transaction } from "@/server/repos/_base";
import {
  loadAnnouncements,
  scheduleAnnouncement,
  sendDueAnnouncements,
} from "@/server/services/announcements";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** DI-03: the owner picks a time on the shop's own clock, read from the shop's row; it is stored and sent as UTC. */
const SYSTEM = systemScope("announcement country tests");
const MIN = 60_000;

afterEach(() => {
  fakePushSink.reset();
});

async function shopIn(country: CountryCode): Promise<{ id: string; owner: ShopScope }> {
  const shop = await makeShop({ country, name: `Demo ${country}` });
  const u = await makeUser();
  await makeStaff(shop.id, u.id, "owner");
  return { id: shop.id, owner: mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" }) };
}

/** The UTC date two days on: 10:00 on it is ahead of now, and within the week, in every one of the countries. */
const day = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString().slice(0, 10);

const scheduleAt = (owner: ShopScope, time: string) =>
  transaction(owner, (tx) =>
    scheduleAnnouncement(
      owner,
      {
        title: "Fresh bread at ten",
        body: "Come by.",
        offerId: null,
        adultsOnly: false,
        when: { kind: "at", day, time },
        ip: "203.0.113.9",
      },
      tx,
    ),
  );

const rowOf = async (id: string) =>
  (await db().select().from(announcements).where(eq(announcements.id, id)))[0];

describe("[DI-03] announcements on the shop's own clock", () => {
  it.each([
    ["PK", "05:00"],
    ["IN", "04:30"],
    ["SA", "07:00"],
  ] as const)("10:00 at a %s shop is stored as %s UTC", async (country, utc) => {
    const { owner } = await shopIn(country);
    const { announcementId, sendAt } = await scheduleAt(owner, "10:00");
    expect(sendAt.toISOString()).toBe(`${day}T${utc}:00.000Z`);
    expect((await rowOf(announcementId))?.sendAt).toEqual(sendAt);
    const view = await loadAnnouncements(owner);
    expect(view.country).toBe(country);
    expect(view.usedByLabel).toMatch(/, 10:00$/);
  });

  it("a Pakistani shop's 10:00 goes at 05:00 UTC: not a minute before, once at it", async () => {
    const { id, owner } = await shopIn("PK");
    const member = await makeUser();
    await makeCustomerProfile(member.id);
    await makeMembership(member.id, id, { marketingOptIn: true });
    const { announcementId } = await scheduleAt(owner, "10:00");
    const due = new Date(`${day}T05:00:00Z`);
    await sendDueAnnouncements(SYSTEM, new Date(due.getTime() - MIN));
    expect(await rowOf(announcementId)).toMatchObject({ status: "scheduled" });
    await sendDueAnnouncements(SYSTEM, due);
    expect(await rowOf(announcementId)).toMatchObject({ status: "sent", recipientCount: 1 });
    const got = await db().select().from(notifications).where(eq(notifications.userId, member.id));
    expect(got).toHaveLength(1);
  });

  it("the input takes no country: whose clock it is comes from the shop's row", () => {
    const base = {
      shopId: "0190f0c0-0000-7000-8000-000000000001",
      title: "Hello",
      body: "There",
      offerId: null,
      adultsOnly: false,
      when: { kind: "at", day, time: "10:00" },
    };
    expect(scheduleAnnouncementInput.safeParse(base).success).toBe(true);
    expect(scheduleAnnouncementInput.safeParse({ ...base, country: "SA" }).success).toBe(false);
    expect(
      scheduleAnnouncementInput.safeParse({ ...base, when: { ...base.when, country: "SA" } })
        .success,
    ).toBe(false);
  });
});
