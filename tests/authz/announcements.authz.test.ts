import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  cancelAnnouncementAction,
  scheduleAnnouncementAction,
} from "@/features/announcements/actions";
import { newId } from "@/lib/id";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { announcements, shopNotices } from "@/server/db/schema";
import { authzMatrix, world } from "./harness";

/**
 * P3-08. Compose/schedule and cancel: the shop's owner only (PRODUCT §14 "Announcements"); staff, other shops and
 * every other role are refused before the service. A random announcement id is NOT_FOUND for the owner.
 */
const later = () => {
  const d = new Date(Date.now() + 2 * 86_400_000);
  return { kind: "at" as const, day: d.toISOString().slice(0, 10), time: "12:00" };
};

authzMatrix("scheduleAnnouncementAction", {
  allow: ["owner_own_shop"],
  run: (w) =>
    scheduleAnnouncementAction({
      shopId: w.shopA.id,
      title: "News",
      body: "Open late on Friday.",
      offerId: null,
      when: later(),
    }),
});

authzMatrix("cancelAnnouncementAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => cancelAnnouncementAction({ shopId: w.shopA.id, announcementId: newId() }),
});

it("[P3-08] staff and another shop's team can't schedule or cancel shop A's announcement, even naming shop A", async () => {
  const w = await world();
  const made = await runAsPrincipal(w.principals.owner_own_shop, () =>
    scheduleAnnouncementAction({
      shopId: w.shopA.id,
      title: "News",
      body: "Open late on Friday.",
      offerId: null,
      when: later(),
    }),
  );
  expect(made.ok).toBe(true);
  if (!made.ok) return;
  const id = made.data.announcementId;
  const slotsA = async () =>
    (await db().select().from(shopNotices).where(eq(shopNotices.shopId, w.shopA.id))).length;
  const before = await slotsA();
  for (const role of ["staff_own_shop", "staff_other_shop", "owner_other_shop"] as const) {
    for (const shopId of [w.shopA.id, w.shopB.id]) {
      const cancelled = await runAsPrincipal(w.principals[role], () =>
        cancelAnnouncementAction({ shopId, announcementId: id }),
      );
      const scheduled = await runAsPrincipal(w.principals[role], () =>
        scheduleAnnouncementAction({
          shopId,
          title: "Mine now",
          body: "x",
          offerId: null,
          when: { kind: "now" },
        }),
      );
      for (const res of [cancelled, scheduled]) {
        expect(res.ok, `${role} via ${shopId === w.shopA.id ? "A" : "B"}`).toBe(
          role === "owner_other_shop" && shopId === w.shopB.id && res === scheduled,
        );
        if (!res.ok) expect(["FORBIDDEN", "NOT_FOUND"]).toContain(res.error.code);
      }
    }
  }
  const [row] = await db().select().from(announcements).where(eq(announcements.id, id));
  expect(row?.status).toBe("scheduled");
  expect(await slotsA()).toBe(before);
});

it("[P3-08] the inputs take no status, count, send time in UTC or author", async () => {
  const w = await world();
  for (const input of [
    {
      shopId: w.shopA.id,
      title: "t",
      body: "b",
      offerId: null,
      when: { kind: "now" },
      status: "sent",
    },
    {
      shopId: w.shopA.id,
      title: "t",
      body: "b",
      offerId: null,
      when: { kind: "now" },
      recipientCount: 9,
    },
    {
      shopId: w.shopA.id,
      title: "t",
      body: "b",
      offerId: null,
      when: { kind: "now" },
      sendAt: "2026-12-09T10:00:00Z",
    },
    {
      shopId: w.shopA.id,
      title: "t",
      body: "b",
      offerId: null,
      when: { kind: "at", day: "2026-12-09" },
    },
    { shopId: w.shopA.id, title: "W".repeat(61), body: "b", offerId: null, when: { kind: "now" } },
    { shopId: w.shopA.id, title: "t", body: "b".repeat(301), offerId: null, when: { kind: "now" } },
    { shopId: w.shopA.id, title: "t", body: "b", offerId: "not-a-uuid", when: { kind: "now" } },
  ]) {
    const res = await runAsPrincipal(w.principals.owner_own_shop, () =>
      scheduleAnnouncementAction(input as Parameters<typeof scheduleAnnouncementAction>[0]),
    );
    expect(res, JSON.stringify(input).slice(0, 120)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
  }
});
