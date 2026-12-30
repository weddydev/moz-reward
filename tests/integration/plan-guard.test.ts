import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { addDays, londonDate } from "@/lib/time";
import { mintShopScope, mintViewAsScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import type { shops } from "@/server/db/schema";
import { plans } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { findActiveShopName, shopSummary } from "@/server/repos/shops";
import { saveMemberNote } from "@/server/services/customers";
import { saveProgramme } from "@/server/services/loyalty-programme";
import { readPlanView } from "@/server/services/plan-guard";
import { requestTagReplacement } from "@/server/services/shop-kit";
import {
  removeGalleryPhoto,
  removeShopPhoto,
  reorderGalleryPhotos,
  saveBusinessDetails,
  saveClosures,
  saveHours,
  saveNotificationPrefs,
  saveProfile,
  saveQuickPicks,
  saveSocialLinks,
} from "@/server/services/shop-settings";
import {
  changeStaffRole,
  deactivateStaffMember,
  inviteStaff,
  resendInvite,
  revokeInvite,
  updateStaffMember,
} from "@/server/services/staff";
import { issueUpload } from "@/server/services/uploads";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P2-10 step C (plan docs/phases/P2-10-plan.md §3; DECISIONS 3 Dec "P2-10 plan"): every restricted action wired so
 * far is refused server-side once the plan has lapsed (PLAN_RESTRICTED), allowed in grace, and decided by the
 * **effective** status (the plan's dates), not the stored one the 07:00 job last wrote.
 */

const IP = "local";
const today = () => londonDate(new Date());
const fakeEmail = (tag: string) => `${tag}-${newId().slice(-10)}@example.com`;

type Shop = { shopId: ShopId; owner: ShopScope; staffId: string; staffUserId: string };

/** A shop with an owner and one staff member; `expiresIn` days on a monthly plan (null: no plan row yet). */
async function shopWith(v: {
  expiresIn: number | null;
  status?: (typeof shops.$inferSelect)["status"];
}): Promise<Shop> {
  const shop = await makeShop({ status: v.status ?? "active" });
  const shopId = shop.id;
  if (v.expiresIn !== null) await planFor(shopId, v.expiresIn);
  const o = await makeUser({ name: "Olivia Owner" });
  await makeStaff(shopId, o.id, "owner");
  const s = await makeUser({ name: "Sam Staff" });
  const staff = await makeStaff(shopId, s.id, "staff");
  return {
    shopId,
    owner: mintShopScope({ userId: o.id, shopId, role: "owner" }),
    staffId: staff.id,
    staffUserId: s.id,
  };
}

const planFor = (shopId: ShopId, expiresIn: number) =>
  db()
    .insert(plans)
    .values({
      shopId,
      type: "monthly",
      startsOn: addDays(today(), expiresIn - 30),
      expiresOn: addDays(today(), expiresIn),
      expirySetOn: addDays(today(), expiresIn - 30),
    });

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

/** Every wired restricted action, as the shop's owner. */
function restrictedActions(t: Shop): Record<string, () => Promise<unknown>> {
  const { owner } = t;
  return {
    "settings: profile": () =>
      saveProfile(owner, {
        name: "Bean & Leaf",
        tradingName: "",
        category: "bakery",
        description: "Fresh bread daily.",
        phone: "020 7946 0018",
        ip: IP,
      }),
    "settings: business": () =>
      saveBusinessDetails(owner, { googlePlaceId: "", vatNumber: "", ip: IP }),
    "settings: quick picks": () => saveQuickPicks(owner, { picks: [], ip: IP }),
    "settings: social links": () => saveSocialLinks(owner, { links: {}, ip: IP }),
    "settings: hours": () => saveHours(owner, { rows: [], ip: IP }),
    "settings: closures": () => saveClosures(owner, { rows: [], ip: IP }),
    "settings: notifications": () =>
      saveNotificationPrefs(owner, {
        notifyRequests: true,
        notifyOwnerApprovals: true,
        notifyFeedback: true,
        weeklyEmail: true,
        ip: IP,
      }),
    "settings: gallery order": () => reorderGalleryPhotos(owner, { ids: [], ip: IP }),
    "settings: remove gallery photo": () =>
      removeGalleryPhoto(owner, { galleryId: newId(), ip: IP }),
    "settings: remove logo": () => removeShopPhoto(owner, { which: "logo", ip: IP }),
    "shop photo upload (logo)": () =>
      transaction(owner, (tx) =>
        issueUpload(
          owner,
          { shopId: t.shopId, purpose: "logo", contentType: "image/jpeg", size: 1000 },
          tx,
        ),
      ),
    "staff invite": () =>
      inviteStaff(owner, {
        email: fakeEmail("new-staff"),
        role: "staff",
        perAwardLimit: 100,
        canRevealPhone: false,
        sessionId: newId(),
        ip: IP,
      }),
    "staff edit": () =>
      updateStaffMember(owner, {
        staffId: t.staffId,
        perAwardLimit: 120,
        canRevealPhone: true,
        ip: IP,
      }),
    "staff role change": () =>
      changeStaffRole(owner, {
        staffId: t.staffId,
        role: "owner",
        perAwardLimit: null,
        sessionId: newId(),
        ip: IP,
      }),
    "loyalty programme": () =>
      transaction(owner, (tx) => saveProgramme(owner, { baseVersion: 0, rules: {} as never }, tx)),
    "tag replacement": () => requestTagReplacement(owner, newId(), IP),
  };
}

describe("[P2-10] restricted mode is enforced server-side (PRODUCT §15)", () => {
  it("[P2-10] every wired restricted action is refused with PLAN_RESTRICTED once the plan has lapsed", async () => {
    const t = await shopWith({ expiresIn: -10, status: "restricted" });
    for (const [name, run] of Object.entries(restrictedActions(t))) {
      expect(await codeOf(run), name).toBe("PLAN_RESTRICTED");
    }
  });

  it("[P2-10] a member note is refused too (the dashboard is read-only)", async () => {
    const t = await shopWith({ expiresIn: -10, status: "restricted" });
    const customer = await makeUser({ name: "Cara Customer" });
    await makeCustomerProfile(customer.id, { fullName: "Cara Customer" });
    const m = await makeMembership(customer.id, t.shopId);
    expect(
      await codeOf(() =>
        saveMemberNote(t.owner, { membershipId: m.id, body: "Likes oat milk", ip: IP }),
      ),
    ).toBe("PLAN_RESTRICTED");
  });

  it("[P2-10] the effective status decides: stored 'grace' but 8 days past the expiry is already restricted", async () => {
    // The 07:00 job hasn't run yet today: the stored state is a day behind.
    const t = await shopWith({ expiresIn: -8, status: "grace" });
    for (const [name, run] of Object.entries(restrictedActions(t))) {
      expect(await codeOf(run), name).toBe("PLAN_RESTRICTED");
    }
  });

  it("[P2-10] in grace (7 days after the expiry) nothing is refused for the plan; a renewal lifts restricted at once", async () => {
    const grace = await shopWith({ expiresIn: -7, status: "grace" });
    // Past the plan check each action meets its own rules (the dummy programme, an unknown tag): only the plan
    // refusal matters here.
    for (const [name, run] of Object.entries(restrictedActions(grace))) {
      expect(await codeOf(run).catch(() => "other error"), name).not.toBe("PLAN_RESTRICTED");
    }
    const lapsed = await shopWith({ expiresIn: -10, status: "restricted" });
    expect(await codeOf(() => saveHours(lapsed.owner, { rows: [], ip: IP }))).toBe(
      "PLAN_RESTRICTED",
    );
    // A renewal moves the expiry on; the stored status is still "restricted" until the job runs.
    await db()
      .update(plans)
      .set({ expiresOn: addDays(today(), 30), expirySetOn: today() })
      .where(eq(plans.shopId, lapsed.shopId));
    expect(await codeOf(() => saveHours(lapsed.owner, { rows: [], ip: IP }))).toBeUndefined();
  });

  it("[P2-10] still allowed while restricted: revoking an invite, deactivating staff, a receipt photo upload", async () => {
    // Invited while the shop had no plan (stored active), then the lapsed plan arrives.
    const t = await shopWith({ expiresIn: null });
    const inv = await inviteStaff(t.owner, {
      email: fakeEmail("pending"),
      role: "staff",
      perAwardLimit: 100,
      canRevealPhone: false,
      sessionId: newId(),
      ip: IP,
    });
    await planFor(t.shopId, -10);
    expect(
      await codeOf(() =>
        resendInvite(t.owner, { inviteId: inv.inviteId, sessionId: undefined, ip: IP }),
      ),
    ).toBe("PLAN_RESTRICTED");
    expect(
      await codeOf(() => revokeInvite(t.owner, { inviteId: inv.inviteId, ip: IP })),
    ).toBeUndefined();
    expect(
      await codeOf(() =>
        deactivateStaffMember(t.owner, { staffId: t.staffId, sessionId: newId(), ip: IP }),
      ),
    ).toBeUndefined();
    // A receipt photo goes with an award (approvals stay allowed): the plan check doesn't apply to it.
    expect(
      await codeOf(() =>
        transaction(t.owner, (tx) =>
          issueUpload(
            t.owner,
            { shopId: t.shopId, purpose: "receipt", contentType: "image/jpeg", size: 1000 },
            tx,
          ),
        ),
      ),
    ).toBeUndefined();
  });

  it("[P2-10] suspended and closed shops refuse the same actions (pending: nothing but a customer's own export)", async () => {
    for (const status of ["suspended", "closed", "pending"] as const) {
      const t = await shopWith({ expiresIn: 60, status });
      expect(await codeOf(() => saveHours(t.owner, { rows: [], ip: IP })), status).toBe(
        "PLAN_RESTRICTED",
      );
    }
  });

  it("[P2-10] sign-in finds a live shop by code whatever its plan state; pending, suspended and closed stay hidden", async () => {
    for (const status of ["active", "expiring", "grace", "restricted"] as const) {
      const shop = await makeShop({ status, name: `Live ${status}` });
      expect(await findActiveShopName(shop.shopCode), status).toBe(`Live ${status}`);
    }
    for (const status of ["pending", "suspended", "closed"] as const) {
      const shop = await makeShop({ status });
      expect(await findActiveShopName(shop.shopCode), status).toBeNull();
    }
  });
});

describe("[P2-12] an admin viewing as the shop gets no plan view (support may not read plans; DECISIONS P2-12 rebase)", () => {
  it("[P2-12] readPlanView returns null for a view-as scope and the shop's plan for its owner", async () => {
    const t = await shopWith({ expiresIn: -10, status: "restricted" });
    expect((await readPlanView(t.owner))?.status).toBe("restricted");
    const admin = await makeUser({ name: "Sam Support" });
    const view = mintViewAsScope({
      userId: admin.id,
      adminRole: "support",
      shopId: t.shopId,
      viewSessionId: newId(),
    });
    expect(await readPlanView(view)).toBeNull();
  });
});

describe("[P2-10] the shell's plan footer reads the effective status (P2-B close QA minor 1)", () => {
  it("[P2-10] shopSummary gives grace / restricted from the plan's dates while the stored status still says active, for owner and staff", async () => {
    const grace = await shopWith({ expiresIn: -3, status: "active" });
    expect((await shopSummary(grace.owner))?.status).toBe("grace");
    const staff = mintShopScope({ userId: grace.staffUserId, shopId: grace.shopId, role: "staff" });
    expect((await shopSummary(staff))?.status).toBe("grace");
    const lapsed = await shopWith({ expiresIn: -10, status: "grace" });
    expect((await shopSummary(lapsed.owner))?.status).toBe("restricted");
    const renewed = await shopWith({ expiresIn: 30, status: "restricted" });
    expect((await shopSummary(renewed.owner))?.status).toBe("active");
  });

  it("[P2-10] admin-held states and a shop with no plan row keep their stored status", async () => {
    const suspended = await shopWith({ expiresIn: -10, status: "suspended" });
    expect((await shopSummary(suspended.owner))?.status).toBe("suspended");
    const noPlan = await shopWith({ expiresIn: null, status: "active" });
    expect((await shopSummary(noPlan.owner))?.status).toBe("active");
  });
});
