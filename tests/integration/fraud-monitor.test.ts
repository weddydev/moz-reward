import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, count, DrizzleQueryError, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { londonDate } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accountBlocks,
  adminMembers,
  auditLogs,
  fraudFlags,
  gameProfiles,
  gameSessions,
  ledgerEntries,
  memberships,
  notifications,
  outbox,
  pointRequests,
  sessions,
  shopStaff,
  users,
} from "@/server/db/schema";
import { type AppError, isAppError } from "@/server/errors";
import { runFlagAction } from "@/server/jobs/fraud-actions";
import { createLogger } from "@/server/log";
import type * as NotifyModule from "@/server/notifications/notify";
import { notificationContent } from "@/server/notifications/push-payload";
import type * as SentryModule from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import { ADMIN_CUSTOMER_MESSAGES } from "@/server/services/admin-customers";
import { approveRequest, reverseAward } from "@/server/services/approvals";
import type * as AuditModule from "@/server/services/audit";
import {
  confirmFraudFlag,
  contactFraudFlagShop,
  dismissFraudFlag,
  FRAUD_MESSAGES,
  FRAUD_WRITE_LIMIT,
  listFraudFlags,
  readFraudFlagDetail,
  retryFraudFlagAction,
  reverseFraudFlagAward,
  suspendFraudFlagCustomer,
  suspendFraudFlagStaff,
  voidFraudFlagGameSession,
} from "@/server/services/fraud-monitor";
import { loadInboxItem } from "@/server/services/notification-inbox";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import type { Job } from "bullmq";
import type { Logger } from "pino";

/**
 * P4-08 step F: the fraud monitor's admin actions, server side (plan docs/plans/p4-08.md §4; design check 11 Dec M1,
 * M7, M8, M9, M10, S6; C-307, H3). Every action takes the flag id and a note or reason only; every target comes from
 * the flag row; money and team actions go through a pending state the worker finishes (or fails, retryable).
 */

// M9's rollback: the one audit write a test names fails (every other audit goes through).
const failing = vi.hoisted(() => ({ action: null as string | null }));
vi.mock("@/server/services/audit", async (importOriginal) => {
  const real = await importOriginal<typeof AuditModule>();
  return {
    ...real,
    audit: (...args: Parameters<typeof real.audit>) => {
      if (failing.action !== null && args[1].action === failing.action) {
        return Promise.reject(new Error("audit write failed (test)"));
      }
      return real.audit(...args);
    },
  };
});

// The notice write fails with this error while a test sets it.
const noticeFails = vi.hoisted(() => ({ with: null as Error | null }));
vi.mock("@/server/notifications/notify", async (importOriginal) => {
  const real = await importOriginal<typeof NotifyModule>();
  return {
    ...real,
    notify: (...args: Parameters<typeof real.notify>) =>
      noticeFails.with === null ? real.notify(...args) : Promise.reject(noticeFails.with),
  };
});

/** Unexpected-error reports (the P4-08 L5 test counts them); nothing is sent from a test run anyway. */
const reported = vi.hoisted(() => vi.fn());
vi.mock("@/server/observability/sentry", async (importOriginal) => ({
  ...(await importOriginal<typeof SentryModule>()),
  reportUnexpected: reported,
}));

const IP = "203.0.113.7";
const NOTE = "Checked the receipts with the shop.";
const REASON = "Repeated fraud confirmed by the monitor.";
/** A final attempt (the job's last): a failure here is dead-lettered and marks the flag `action_failed`. */
const FINAL = { attemptsMade: 2, opts: { attempts: 3 } } as unknown as Job;
const FIRST = { attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job;

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function admin(role: "owner" | "support" | "moderator" | "finance"): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

/** A shop with an owner and a staff member, and a customer's approved visit (1,000-gold ingots). */
async function world() {
  const shop = await makeShop();
  const owner = await makeUser();
  const staffer = await makeUser();
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  const customer = await makeUser();
  await makeCustomerProfile(customer.id);
  const member = await makeMembership(customer.id, shop.id);
  const visit = await approvedVisit(member, { amountPence: 450 });
  return { shop, owner, staffer, customer, member, visit };
}
type World = Awaited<ReturnType<typeof world>>;

/** A flag as the worker records it (the columns given win over the insert trigger's fill). */
async function flag(over: Partial<typeof fraudFlags.$inferInsert> = {}) {
  const [row] = await db()
    .insert(fraudFlags)
    .values({ rule: "award_to_team_member", entity: "receipt", entityId: newId(), ...over })
    .returning();
  if (!row) throw new Error("no flag");
  return row;
}
const receiptFlag = (w: World) =>
  flag({
    rule: "award_to_team_member",
    entity: "receipt",
    entityId: w.visit.receiptId,
    details: {
      shopId: w.shop.id,
      requestId: w.visit.requestId,
      membershipId: w.member.id,
      teamRole: "staff",
    },
  });
const staffFlag = (w: World, staffUserId = w.staffer.id) =>
  flag({
    rule: "staff_customer_weekly",
    entity: "staff_customer_week",
    entityId: newId(),
    shopId: w.shop.id,
    subjectUserId: w.customer.id,
    staffUserId,
  });

const flagRow = async (id: string) =>
  (await db().select().from(fraudFlags).where(eq(fraudFlags.id, id)))[0];
const audits = (action: string, entityId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));
const jobsFor = async (jobName: string, flagId: string) =>
  (
    await db()
      .select()
      .from(outbox)
      .where(and(eq(outbox.queue, "fraud"), eq(outbox.jobName, jobName)))
  ).filter((r) => JSON.stringify(r.payload).includes(flagId));
const reversalRows = (receiptId: string) =>
  db()
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.receiptId, receiptId), eq(ledgerEntries.type, "reversal")));
const noticesFor = (type: string, userId: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.type, type), eq(notifications.userId, userId)));

/** A step-up grant for this admin, session and flag (stands in for a verified authenticator code). */
async function grant(
  scope: AdminScope,
  flagId: string,
  purpose: "fraud-reverse" | "fraud-staff-suspend",
) {
  const sessionId = newId();
  await storeStepUpGrant({ sessionId, userId: scope.userId, flagId, purpose });
  return sessionId;
}

describe("[P4-08] fraud monitor: list and detail are audited (M1)", () => {
  it("writes one admin.read per list page with the filter names only, and one per detail with the flag id", async () => {
    const w = await world();
    const f = await receiptFlag(w);
    const mod = await admin("moderator");
    const page = await listFraudFlags(mod, { status: "open", shopId: w.shop.id, severity: "high" });
    expect(page.items.map((i) => i.id)).toEqual([f.id]);
    expect(page.items[0]?.shopName).toBeTruthy();
    expect(page.next).toBeNull();
    const reads = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, mod.userId), eq(auditLogs.action, "admin.read")));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.entity).toBe("fraud_flag");
    expect((reads[0]?.meta as { filters: string[] }).filters).toEqual([
      "status",
      "severity",
      "shop",
    ]);
    expect(JSON.stringify(reads[0]?.meta)).not.toContain(w.shop.id);

    const detail = await readFraudFlagDetail(mod, f.id);
    expect(detail).toMatchObject({
      id: f.id,
      receiptNumber: w.visit.receiptNumber,
      receiptReversed: false,
    });
    expect(await audits("admin.read", f.id)).toHaveLength(1);
  });

  it("refuses finance (no flag is ever theirs) and says NOT_FOUND for a flag that doesn't exist", async () => {
    const finance = await admin("finance");
    expect((await appError(() => listFraudFlags(finance, { status: "open" }))).code).toBe(
      "FORBIDDEN",
    );
    const support = await admin("support");
    expect((await appError(() => readFraudFlagDetail(support, newId()))).code).toBe("NOT_FOUND");
  });
});

describe("[P4-08] fraud monitor: dismiss and confirm", () => {
  it("dismisses with a note (moderator may), keeps the note in the audit row, and a second dismiss is a CONFLICT", async () => {
    const w = await world();
    const f = await receiptFlag(w);
    const mod = await admin("moderator");
    const empty = await appError(() => dismissFraudFlag(mod, { flagId: f.id, note: "  ", ip: IP }));
    expect(empty.code).toBe("VALIDATION");
    await dismissFraudFlag(mod, { flagId: f.id, note: NOTE, ip: IP });
    expect(await flagRow(f.id)).toMatchObject({
      status: "dismissed",
      resolution: "dismissed",
      resolvedBy: mod.userId,
    });
    const [row] = await audits("fraud_flag.dismiss", f.id);
    expect(row?.meta).toMatchObject({ note: NOTE, rule: "award_to_team_member" });
    const again = await appError(() => dismissFraudFlag(mod, { flagId: f.id, note: NOTE, ip: IP }));
    expect(again).toMatchObject({ code: "CONFLICT", message: FRAUD_MESSAGES.handled });
  });

  it("two admins at once: one wins, the other is told it was already handled", async () => {
    const w = await world();
    const f = await receiptFlag(w);
    const [a, b] = await Promise.all([admin("owner"), admin("support")]);
    const results = await Promise.allSettled([
      dismissFraudFlag(a, { flagId: f.id, note: NOTE, ip: IP }),
      confirmFraudFlag(b, { flagId: f.id, note: "", ip: IP }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected");
    expect(isAppError(lost?.reason) && lost.reason.code).toBe("CONFLICT");
  });

  it("confirms with no action; a moderator can't take a money or team action", async () => {
    const w = await world();
    const f = await receiptFlag(w);
    const mod = await admin("moderator");
    for (const run of [
      () =>
        reverseFraudFlagAward(mod, { flagId: f.id, reason: "mistake", sessionId: newId(), ip: IP }),
      () => suspendFraudFlagCustomer(mod, { flagId: f.id, reason: REASON, ip: IP }),
      () => suspendFraudFlagStaff(mod, { flagId: f.id, note: "", sessionId: newId(), ip: IP }),
      () => contactFraudFlagShop(mod, { flagId: f.id, message: "Please check.", ip: IP }),
      () => voidFraudFlagGameSession(mod, { flagId: f.id, note: "", ip: IP }),
      () => retryFraudFlagAction(mod, { flagId: f.id, sessionId: newId(), ip: IP }),
    ]) {
      expect((await appError(run)).code).toBe("FORBIDDEN");
    }
    await confirmFraudFlag(mod, { flagId: f.id, note: "", ip: IP });
    expect(await flagRow(f.id)).toMatchObject({ status: "confirmed", resolution: "no_action" });
    expect(await audits("fraud_flag.confirm", f.id)).toHaveLength(1);
  });
});

describe("[P4-08] fraud monitor: reverse an award (M7, M8, shared reversal core)", () => {
  it("refuses a flag that isn't about a receipt, and a reversal without a fresh step-up", async () => {
    const w = await world();
    const owner = await admin("owner");
    const other = await staffFlag(w);
    const sid = await grant(owner, other.id, "fraud-reverse");
    const notReceipt = await appError(() =>
      reverseFraudFlagAward(owner, { flagId: other.id, reason: "mistake", sessionId: sid, ip: IP }),
    );
    expect(notReceipt).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.notReceipt });
    const f = await receiptFlag(w);
    const noGrant = await appError(() =>
      reverseFraudFlagAward(owner, { flagId: f.id, reason: "mistake", sessionId: newId(), ip: IP }),
    );
    expect(noGrant.code).toBe("MFA_REQUIRED");
    expect((await flagRow(f.id))?.status).toBe("open");
  });

  it("asks the worker with the flag id only; the worker reverses through the shop's core, once", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    const sid = await grant(support, f.id, "fraud-reverse");
    await reverseFraudFlagAward(support, {
      flagId: f.id,
      reason: "wrong_customer",
      sessionId: sid,
      ip: IP,
    });
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "reversal_requested",
    });
    const [job] = await jobsFor("flag-reverse", f.id);
    expect((job?.payload as { data: unknown }).data).toEqual({ flagId: f.id });
    expect(await audits("fraud_flag.reverse", f.id)).toHaveLength(1);

    expect(await runFlagAction("reverse", { flagId: f.id }, support, FIRST)).toMatchObject({
      outcome: "reversed",
    });
    const rows = await reversalRows(w.visit.receiptId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ points: -w.visit.gold, createdBy: support.userId });
    const [m] = await db().select().from(memberships).where(eq(memberships.id, w.member.id));
    expect(m?.progressGold).toBe(0);
    expect(await noticesFor("award_reversed", w.customer.id)).toHaveLength(1);
    const [ledgerAudit] = await audits("ledger.reverse", w.visit.receiptId);
    expect(ledgerAudit?.meta).toMatchObject({
      adminId: support.userId,
      flagId: f.id,
      reason: "wrong_customer",
    });
    expect(await flagRow(f.id)).toMatchObject({ resolution: "reversed" });
    expect(await audits("fraud_flag.action_done", f.id)).toHaveLength(1);

    // A replay finds the flag no longer pending: nothing moves.
    expect(await runFlagAction("reverse", { flagId: f.id }, support, FIRST)).toEqual({
      skipped: "not-pending",
    });
    expect(await reversalRows(w.visit.receiptId)).toHaveLength(1);
  });

  it("an award the shop already reversed: no second row, the flag still ends `reversed`", async () => {
    const w = await world();
    const owner = await admin("owner");
    const f = await receiptFlag(w);
    const sid = await grant(owner, f.id, "fraud-reverse");
    await reverseFraudFlagAward(owner, { flagId: f.id, reason: "refund", sessionId: sid, ip: IP });
    const shopOwner = mintShopScope({ userId: w.owner.id, shopId: w.shop.id, role: "owner" });
    await transaction(shopOwner, (tx) =>
      reverseAward(shopOwner, { receiptId: w.visit.receiptId, reason: "refund" }, tx),
    );
    expect(await runFlagAction("reverse", { flagId: f.id }, owner, FIRST)).toMatchObject({
      outcome: "reversed",
      alreadyReversed: true,
    });
    expect(await reversalRows(w.visit.receiptId)).toHaveLength(1);
    expect((await flagRow(f.id))?.resolution).toBe("reversed");
  });

  it("an admin who lost the monitor role since: the worker refuses and the flag shows `action_failed`", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    const sid = await grant(support, f.id, "fraud-reverse");
    await reverseFraudFlagAward(support, {
      flagId: f.id,
      reason: "mistake",
      sessionId: sid,
      ip: IP,
    });
    await db()
      .update(adminMembers)
      .set({ role: "finance" })
      .where(eq(adminMembers.userId, support.userId));
    await expect(runFlagAction("reverse", { flagId: f.id }, support, FINAL)).rejects.toThrow();
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "action_failed",
      failedResolution: "reversal_requested",
    });
    expect(await reversalRows(w.visit.receiptId)).toHaveLength(0);
    expect(await audits("fraud_flag.action_failed", f.id)).toHaveLength(1);
  });
});

describe("[P4-08] fraud monitor: suspend the customer in one transaction (M9)", () => {
  it("refuses a flag that names no customer", async () => {
    const owner = await admin("owner");
    const f = await flag({ rule: "device_many_accounts", entity: "device_month", details: {} });
    expect(f.subjectUserId).toBeNull();
    const err = await appError(() =>
      suspendFraudFlagCustomer(owner, { flagId: f.id, reason: REASON, ip: IP }),
    );
    expect(err).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.noSubject });
  });

  it("[P4-08] [P4-09] refuses a device-cap flag (rule 6b) on a team member (the definer's 'team', MUST 3): nothing changes, the detail hides the action", async () => {
    const w = await world();
    const owner = await admin("owner");
    for (const teamUser of [w.staffer, w.owner]) {
      const f = await flag({
        rule: "device_signal_cap",
        entity: "user_day",
        details: { userId: teamUser.id, ukDay: "2026-12-11", rows: 12 },
      });
      expect(f.subjectUserId).toBe(teamUser.id);
      expect((await readFraudFlagDetail(owner, f.id)).fits.suspendCustomer).toBe(false);
      const err = await appError(() =>
        suspendFraudFlagCustomer(owner, { flagId: f.id, reason: REASON, ip: IP }),
      );
      expect(err).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.teamSubject });
      const [u] = await db().select().from(users).where(eq(users.id, teamUser.id));
      expect(u?.blockedAt).toBeNull();
      expect(
        await db().select().from(accountBlocks).where(eq(accountBlocks.userId, teamUser.id)),
      ).toHaveLength(0);
      expect(await flagRow(f.id)).toMatchObject({ status: "open", resolution: null });
      expect(await audits("customer.block", teamUser.id)).toHaveLength(0);
      expect(await audits("fraud_flag.act", f.id)).toHaveLength(0);
    }
    // The same rule on a customer still fits.
    const c = await flag({
      rule: "device_signal_cap",
      entity: "user_day",
      details: { userId: w.customer.id, ukDay: "2026-12-11", rows: 12 },
    });
    expect((await readFraudFlagDetail(owner, c.id)).fits.suspendCustomer).toBe(true);
  });

  it("[P4-09] an admin subject: the detail hides the action and the server refuses (FOLLOWUPS L2)", async () => {
    const owner = await admin("owner");
    const other = await admin("moderator");
    const f = await flag({
      rule: "device_signal_cap",
      entity: "user_day",
      details: { userId: other.userId, ukDay: "2026-12-11", rows: 12 },
    });
    expect(f.subjectUserId).toBe(other.userId);
    const detail = await readFraudFlagDetail(owner, f.id);
    expect(detail.subjectIsAdmin).toBe(true);
    expect(detail.fits.suspendCustomer).toBe(false);
    const err = await appError(() =>
      suspendFraudFlagCustomer(owner, { flagId: f.id, reason: REASON, ip: IP }),
    );
    expect(err).toMatchObject({ code: "CONFLICT", message: ADMIN_CUSTOMER_MESSAGES.admin });
    expect(await flagRow(f.id)).toMatchObject({ status: "open", resolution: null });
    expect(await audits("customer.block", other.userId)).toHaveLength(0);
  });

  it("blocks the flag's customer, closes the flag and writes both audit rows together", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    expect(f.subjectUserId).toBe(w.customer.id);
    await suspendFraudFlagCustomer(support, { flagId: f.id, reason: REASON, ip: IP });
    const [u] = await db().select().from(users).where(eq(users.id, w.customer.id));
    expect(u?.blockedAt).not.toBeNull();
    expect(
      await db().select().from(accountBlocks).where(eq(accountBlocks.userId, w.customer.id)),
    ).toHaveLength(1);
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "customer_suspended",
    });
    const [block] = await audits("customer.block", w.customer.id);
    expect(block?.meta).toMatchObject({ flagId: f.id });
    expect(await audits("fraud_flag.act", f.id)).toHaveLength(1);
  });

  it("a failed audit write rolls back the block and the flag", async () => {
    const w = await world();
    const owner = await admin("owner");
    const f = await receiptFlag(w);
    failing.action = "fraud_flag.act";
    try {
      await expect(
        suspendFraudFlagCustomer(owner, { flagId: f.id, reason: REASON, ip: IP }),
      ).rejects.toThrow();
    } finally {
      failing.action = null;
    }
    const [u] = await db().select().from(users).where(eq(users.id, w.customer.id));
    expect(u?.blockedAt).toBeNull();
    expect(
      await db().select().from(accountBlocks).where(eq(accountBlocks.userId, w.customer.id)),
    ).toHaveLength(0);
    expect((await flagRow(f.id))?.status).toBe("open");
    expect(await audits("customer.block", w.customer.id)).toHaveLength(0);
  });
});

describe("[P4-08] fraud monitor: suspend a team member (S6)", () => {
  it("refuses at once an owner, a member who has left, someone not on that shop's team, and no step-up", async () => {
    const w = await world();
    const owner = await admin("owner");
    const cases: Array<[string, string]> = [];
    const ownerFlag = await staffFlag(w, w.owner.id);
    cases.push([ownerFlag.id, FRAUD_MESSAGES.ownerStaff]);
    const left = await makeUser();
    await makeStaff(w.shop.id, left.id, "staff");
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, left.id));
    cases.push([(await staffFlag(w, left.id)).id, FRAUD_MESSAGES.memberLeft]);
    const elsewhere = await makeUser();
    await makeStaff((await makeShop()).id, elsewhere.id, "staff");
    cases.push([(await staffFlag(w, elsewhere.id)).id, FRAUD_MESSAGES.notMember]);
    for (const [flagId, message] of cases) {
      const sid = await grant(owner, flagId, "fraud-staff-suspend");
      const err = await appError(() =>
        suspendFraudFlagStaff(owner, { flagId, note: "", sessionId: sid, ip: IP }),
      );
      expect(err).toMatchObject({ code: "VALIDATION", message });
    }
    const f = await staffFlag(w);
    const noGrant = await appError(() =>
      suspendFraudFlagStaff(owner, { flagId: f.id, note: "", sessionId: newId(), ip: IP }),
    );
    expect(noGrant.code).toBe("MFA_REQUIRED");
  });

  it("the worker deactivates the member at once: sessions end, owners told, the next approval refused", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await staffFlag(w);
    await db()
      .insert(sessions)
      .values({
        id: newId(),
        userId: w.staffer.id,
        token: newId(),
        expiresAt: new Date(Date.now() + 86_400_000),
      });
    const sid = await grant(support, f.id, "fraud-staff-suspend");
    await suspendFraudFlagStaff(support, { flagId: f.id, note: NOTE, sessionId: sid, ip: IP });
    expect(await flagRow(f.id)).toMatchObject({ resolution: "staff_suspension_requested" });
    const [job] = await jobsFor("flag-staff-suspend", f.id);
    expect((job?.payload as { data: unknown }).data).toEqual({ flagId: f.id });

    await runFlagAction("staff-suspend", { flagId: f.id }, support, FIRST);
    const [row] = await db()
      .select()
      .from(shopStaff)
      .where(and(eq(shopStaff.shopId, w.shop.id), eq(shopStaff.userId, w.staffer.id)));
    expect(row?.active).toBe(false);
    const [left] = await db()
      .select({ n: count() })
      .from(sessions)
      .where(eq(sessions.userId, w.staffer.id));
    expect(left?.n).toBe(0);
    expect(await noticesFor("fraud_staff_suspended", w.owner.id)).toHaveLength(1);
    expect((await flagRow(f.id))?.resolution).toBe("staff_suspended");

    const [request] = await db()
      .insert(pointRequests)
      .values({
        membershipId: w.member.id,
        userId: w.customer.id,
        shopId: w.shop.id,
        idempotencyKey: newId(),
        requestedAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: pointRequests.id });
    const staffScope = mintShopScope({ userId: w.staffer.id, shopId: w.shop.id, role: "staff" });
    const refused = await appError(() =>
      transaction(staffScope, (tx) =>
        approveRequest(
          staffScope,
          { requestId: request?.id ?? "", amountPence: 300, items: null },
          tx,
        ),
      ),
    );
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(refused.code);
  });

  it("a fit that fails at the worker's last attempt → `action_failed`; owner/support retry it to the same pending state", async () => {
    const w = await world();
    const owner = await admin("owner");
    const f = await staffFlag(w);
    const sid = await grant(owner, f.id, "fraud-staff-suspend");
    await suspendFraudFlagStaff(owner, { flagId: f.id, note: "", sessionId: sid, ip: IP });
    // Promoted to owner before the worker ran: never suspended from here.
    await db().update(shopStaff).set({ role: "owner" }).where(eq(shopStaff.userId, w.staffer.id));
    await expect(runFlagAction("staff-suspend", { flagId: f.id }, owner, FINAL)).rejects.toThrow();
    expect(await flagRow(f.id)).toMatchObject({ resolution: "action_failed" });
    expect(await audits("fraud_flag.action_failed", f.id)).toHaveLength(1);

    await db().update(shopStaff).set({ role: "staff" }).where(eq(shopStaff.userId, w.staffer.id));
    const support = await admin("support");
    const noGrant = await appError(() =>
      retryFraudFlagAction(support, { flagId: f.id, sessionId: newId(), ip: IP }),
    );
    expect(noGrant.code).toBe("MFA_REQUIRED");
    const sid2 = await grant(support, f.id, "fraud-staff-suspend");
    await retryFraudFlagAction(support, { flagId: f.id, sessionId: sid2, ip: IP });
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "staff_suspension_requested",
      resolvedBy: support.userId,
    });
    expect(await jobsFor("flag-staff-suspend", f.id)).toHaveLength(2);
    expect(await audits("fraud_flag.retry", f.id)).toHaveLength(1);
    const notFailed = await appError(() =>
      retryFraudFlagAction(support, { flagId: f.id, sessionId: newId(), ip: IP }),
    );
    expect(notFailed).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.notFailed });
  });
});

describe("[P4-08] fraud monitor: the failure itself can't be recorded (task security review L5)", () => {
  it("[P4-08] reports it once, keeps the job's own error, and the flag waits for a System page retry, which finishes it", async () => {
    const w = await world();
    const owner = await admin("owner");
    const f = await staffFlag(w);
    const sid = await grant(owner, f.id, "fraud-staff-suspend");
    await suspendFraudFlagStaff(owner, { flagId: f.id, note: "", sessionId: sid, ip: IP });
    // The action can't be carried out (promoted to owner), and neither can the note that says so.
    await db().update(shopStaff).set({ role: "owner" }).where(eq(shopStaff.userId, w.staffer.id));
    reported.mockClear();
    failing.action = "fraud_flag.action_failed";
    let thrown: unknown;
    try {
      thrown = await runFlagAction("staff-suspend", { flagId: f.id }, owner, FINAL).then(
        () => null,
        (e: unknown) => e,
      );
    } finally {
      failing.action = null;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain("audit write failed (test)");
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(
      expect.objectContaining({ message: "audit write failed (test)" }),
      { where: "fraud flag action_failed" },
    );
    expect(await flagRow(f.id)).toMatchObject({ resolution: "staff_suspension_requested" });
    expect(await audits("fraud_flag.action_failed", f.id)).toHaveLength(0);

    // The cause fixed, the dead letter's Retry runs the same job again (a fresh set of attempts).
    await db().update(shopStaff).set({ role: "staff" }).where(eq(shopStaff.userId, w.staffer.id));
    expect(await runFlagAction("staff-suspend", { flagId: f.id }, owner, FIRST)).toMatchObject({
      outcome: "staff_suspended",
    });
    expect(await flagRow(f.id)).toMatchObject({ resolution: "staff_suspended" });
    expect(reported).toHaveBeenCalledTimes(1);
  });
});

describe("[P4-08] fraud monitor: contact the shop (M10)", () => {
  it("refuses an empty or over-long message and a flag without a shop; strips control characters", async () => {
    const w = await world();
    const owner = await admin("owner");
    const noShop = await flag({
      rule: "device_many_accounts",
      entity: "device_month",
      details: {},
    });
    expect(
      await appError(() =>
        contactFraudFlagShop(owner, { flagId: noShop.id, message: "Hello there.", ip: IP }),
      ),
    ).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.noShop });
    const f = await receiptFlag(w);
    expect(
      (
        await appError(() =>
          contactFraudFlagShop(owner, { flagId: f.id, message: "x".repeat(501), ip: IP }),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await appError(() =>
          contactFraudFlagShop(owner, { flagId: f.id, message: "\u0007 \t", ip: IP }),
        )
      ).code,
    ).toBe("VALIDATION");
    await contactFraudFlagShop(owner, {
      flagId: f.id,
      message: "Please check\u0007 the receipts\napproved on Friday.\u001b",
      ip: IP,
    });
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "shop_contacted",
      contactMessage: "Please check the receipts\napproved on Friday.",
    });
    const [job] = await jobsFor("flag-contact", f.id);
    expect((job?.payload as { data: unknown }).data).toEqual({ flagId: f.id });
    const [a] = await audits("fraud_flag.contact_shop", f.id);
    expect(JSON.stringify(a?.meta)).not.toContain("Friday");
  });

  it("the worker gives the owners an in-app notice with the message; the push body stays generic; once", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    await contactFraudFlagShop(support, {
      flagId: f.id,
      message: "Please call us about receipt checks.",
      ip: IP,
    });
    await runFlagAction("contact", { flagId: f.id }, support, FIRST);
    await runFlagAction("contact", { flagId: f.id }, support, FIRST);
    const rows = await noticesFor("fraud_review", w.owner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({
      shopId: w.shop.id,
      receiptNumber: w.visit.receiptNumber,
      message: "Please call us about receipt checks.",
    });
    expect(await noticesFor("fraud_review", w.staffer.id)).toHaveLength(0);
    const push = notificationContent(
      rows[0] ?? { type: "", payload: {} },
      { shopName: null },
      "https://example.test",
    );
    expect(push?.body).toBe("The Moz Rewards team sent you a message about a points review.");
    expect(JSON.stringify(push)).not.toContain("receipt checks");
    // In the inbox (only there) the row shows the team's message.
    const item = await loadInboxItem(mintCustomerScope({ userId: w.owner.id }), rows[0]?.id ?? "");
    expect(item?.body).toBe("Please call us about receipt checks.");
  });

  it("[P5-14] an undelivered message shows as failed; a retry needs no step-up and the shop gets it once", async () => {
    const w = await world();
    const asker = await admin("support");
    const support = await admin("support");
    const f = await receiptFlag(w);
    const message = "Please call us about receipt checks.";
    await contactFraudFlagShop(asker, { flagId: f.id, message, ip: IP });
    const closedAt = (await flagRow(f.id))?.closedAt;
    expect(closedAt).toBeInstanceOf(Date);

    // The asking admin lost the role: the worker refuses, and the last attempt records the failure.
    await db()
      .update(adminMembers)
      .set({ role: "finance" })
      .where(eq(adminMembers.userId, asker.userId));
    await expect(runFlagAction("contact", { flagId: f.id }, asker, FINAL)).rejects.toThrow();
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "action_failed",
      failedResolution: "shop_contacted",
      contactMessage: message,
      closedAt,
    });
    expect(await noticesFor("fraud_review", w.owner.id)).toHaveLength(0);
    const [failure] = await audits("fraud_flag.action_failed", f.id);
    expect(failure?.meta).toEqual({ resolution: "shop_contacted" });
    // While it is failed, a replay of the old job sends nothing.
    expect(await runFlagAction("contact", { flagId: f.id }, support, FIRST)).toEqual({
      skipped: "not-pending",
    });

    const moderator = await admin("moderator");
    const retry = { flagId: f.id, sessionId: undefined, ip: IP };
    expect((await appError(() => retryFraudFlagAction(moderator, retry))).code).toBe("FORBIDDEN");
    expect((await readFraudFlagDetail(support, f.id)).fits.retry).toBe(true);
    expect(await retryFraudFlagAction(support, retry)).toEqual({ resolution: "shop_contacted" });
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "shop_contacted",
      failedResolution: null,
      contactMessage: message,
      closedAt,
    });
    expect(await jobsFor("flag-contact", f.id)).toHaveLength(2);

    // The retry's job, its replay and the old dead letter retried from the System page: one notice, one push job.
    expect(await runFlagAction("contact", { flagId: f.id }, support, FIRST)).toEqual({
      outcome: "shop_contacted",
      recipients: 1,
    });
    for (let i = 0; i < 2; i += 1)
      expect(await runFlagAction("contact", { flagId: f.id }, support, FIRST)).toEqual({
        skipped: "already-sent",
      });
    const rows = await noticesFor("fraud_review", w.owner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.createdAt).toEqual(closedAt);
    const pushes = await db().select().from(outbox).where(eq(outbox.jobName, "push-system"));
    expect(
      pushes.filter((p) => JSON.stringify(p.payload).includes(rows[0]?.id ?? "-")),
    ).toHaveLength(1);
  });

  it("[P5-14] a message the shop already has never turns into a failure", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    await contactFraudFlagShop(support, { flagId: f.id, message: "Please call us.", ip: IP });
    await runFlagAction("contact", { flagId: f.id }, support, FIRST);
    expect(await noticesFor("fraud_review", w.owner.id)).toHaveLength(1);
    await db()
      .update(adminMembers)
      .set({ role: "finance" })
      .where(eq(adminMembers.userId, support.userId));
    await expect(runFlagAction("contact", { flagId: f.id }, support, FINAL)).rejects.toThrow();
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "shop_contacted",
      failedResolution: null,
    });
    expect(await audits("fraud_flag.action_failed", f.id)).toHaveLength(0);
  });

  it("[P5-14] a shop with no active owner: the flag shows the failure at once, and a retry reaches the next owner", async () => {
    const support = await admin("support");
    const shop = await makeShop();
    const owner = await makeUser();
    const f = await flag({
      rule: "staff_customer_weekly",
      entity: "staff_customer_week",
      entityId: newId(),
      shopId: shop.id,
    });
    await contactFraudFlagShop(support, { flagId: f.id, message: "Please call us.", ip: IP });
    // No attempt can reach anybody, so the first one is the last.
    await expect(runFlagAction("contact", { flagId: f.id }, support, FIRST)).rejects.toThrow(
      "the shop has no active owner",
    );
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "action_failed",
      failedResolution: "shop_contacted",
      contactMessage: "Please call us.",
    });
    await makeStaff(shop.id, owner.id, "owner");
    await retryFraudFlagAction(support, { flagId: f.id, sessionId: undefined, ip: IP });
    expect(await runFlagAction("contact", { flagId: f.id }, support, FIRST)).toEqual({
      outcome: "shop_contacted",
      recipients: 1,
    });
    expect(await noticesFor("fraud_review", owner.id)).toHaveLength(1);
  });

  it("[P5-14] a failure that can't be recorded logs why, never the message or who it was for", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    const message = "Ask Hannah about\nthe Friday receipts.";
    await contactFraudFlagShop(support, { flagId: f.id, message, ip: IP });
    const lines: string[] = [];
    const holder = ((globalThis as { __mozLog?: { logger?: Logger | undefined } }).__mozLog ??= {});
    const before = holder.logger;
    holder.logger = createLogger({
      level: "info",
      destination: { write: (line: string) => void lines.push(line) },
    });
    noticeFails.with = new DrizzleQueryError(
      'insert into "notifications" ("user_id", "payload") values ($1, $2)',
      [w.owner.id, JSON.stringify({ message }), message],
      new Error("connection terminated"),
    );
    failing.action = "fraud_flag.action_failed";
    try {
      await expect(runFlagAction("contact", { flagId: f.id }, support, FINAL)).rejects.toThrow();
    } finally {
      noticeFails.with = null;
      failing.action = null;
      holder.logger = before;
    }
    const line = lines.find((l) => l.includes("fraud flag action_failed not recorded")) ?? "";
    for (const secret of ["Hannah", "Friday", w.owner.id])
      expect(lines.join("\n")).not.toContain(secret);
    expect(line).toContain(f.id);
    expect(line).toContain("Failed query");
    expect(line).toContain("connection terminated");
  });

  /** Runs the jobs at once: each waits, in this order, for the flag's row lock that this test holds and lets go. */
  async function atOnce(flagId: string, jobs: (() => Promise<unknown>)[]) {
    const running: Promise<PromiseSettledResult<unknown>[]>[] = [];
    await db().transaction(async (tx) => {
      await tx.select().from(fraudFlags).where(eq(fraudFlags.id, flagId)).for("update");
      for (const [i, job] of jobs.entries()) {
        running.push(Promise.allSettled([job()]));
        await expect
          .poll(
            async () => {
              const [waiting] = await db().execute<{ n: number }>(sql`
                SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'
                   AND query ILIKE '%fraud_flags%'`);
              return waiting?.n;
            },
            { timeout: 10_000 },
          )
          .toBe(i + 1);
      }
    });
    return (await Promise.all(running)).flat();
  }

  it("[P5-14] two contact jobs for one flag at once give one notice", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    await contactFraudFlagShop(support, { flagId: f.id, message: "Please call us.", ip: IP });
    const job = () => runFlagAction("contact", { flagId: f.id }, support, FIRST);
    expect(await atOnce(f.id, [job, job])).toEqual([
      { status: "fulfilled", value: { outcome: "shop_contacted", recipients: 1 } },
      { status: "fulfilled", value: { skipped: "already-sent" } },
    ]);
    expect(await noticesFor("fraud_review", w.owner.id)).toHaveLength(1);
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "shop_contacted",
      failedResolution: null,
    });
  });

  it("[P5-14] a contact job against another one's failure: sent and contacted, or failed and not sent; a retry then sends it once", async () => {
    const gone = await admin("support");
    const support = await admin("support");
    await db()
      .update(adminMembers)
      .set({ role: "finance" })
      .where(eq(adminMembers.userId, gone.userId));
    for (const first of ["send", "fail"] as const) {
      const w = await world();
      const f = await receiptFlag(w);
      await contactFraudFlagShop(support, { flagId: f.id, message: "Please call us.", ip: IP });
      const send = () => runFlagAction("contact", { flagId: f.id }, support, FIRST);
      // This admin lost the role, so the job's only step at the flag is to record the failure.
      const fail = () => runFlagAction("contact", { flagId: f.id }, gone, FINAL);
      const settled = await atOnce(f.id, first === "send" ? [send, fail] : [fail, send]);
      expect(settled.map((s) => s.status)).toEqual(
        first === "send" ? ["fulfilled", "rejected"] : ["rejected", "fulfilled"],
      );
      const sent = first === "send";
      expect(await noticesFor("fraud_review", w.owner.id)).toHaveLength(sent ? 1 : 0);
      expect(await flagRow(f.id)).toMatchObject({
        resolution: sent ? "shop_contacted" : "action_failed",
        failedResolution: sent ? null : "shop_contacted",
      });
      if (sent) continue;
      await retryFraudFlagAction(support, { flagId: f.id, sessionId: undefined, ip: IP });
      await send();
      expect(await noticesFor("fraud_review", w.owner.id)).toHaveLength(1);
      expect(await flagRow(f.id)).toMatchObject({ resolution: "shop_contacted" });
    }
  });
});

describe("[P4-08] fraud monitor: void a game session (C-307, H3: no claw-back)", () => {
  async function scored(userId: string, score: number) {
    const [row] = await db()
      .insert(gameSessions)
      .values({
        userId,
        ukDay: "2000-01-01",
        weekStart: "2000-01-01",
        status: "scored",
        submittedAt: new Date(),
        score,
        gameMs: score * 400 + 400,
        drops: [400],
        perfects: 0,
        payloadHash: Buffer.alloc(32, 5),
      })
      .returning({ id: gameSessions.id });
    return row?.id ?? "";
  }
  const gameFlag = (userId: string, sessionId: string | undefined) =>
    flag({
      rule: "game_score_pattern",
      entity: "game_player_day",
      entityId: newId(),
      subjectUserId: userId,
      details: {
        userId,
        ukDay: "2000-01-01",
        perfects: 30,
        drops: 30,
        score: 30,
        ...(sessionId ? { sessionId } : {}),
      },
    });

  it("refuses a flag without a scored session of its own player (details tampered to another player's session)", async () => {
    const owner = await admin("owner");
    const [player, other] = await Promise.all([makeUser(), makeUser()]);
    const theirs = await scored(other.id, 20);
    for (const f of [
      await gameFlag(player.id, theirs),
      await gameFlag(player.id, undefined),
      await flag(),
    ]) {
      const err = await appError(() =>
        voidFraudFlagGameSession(owner, { flagId: f.id, note: "", ip: IP }),
      );
      expect(err).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.notGame });
    }
  });

  it("takes the session off the board and recomputes the best; the bonus and the ledger stay", async () => {
    const owner = await admin("owner");
    const player = await makeUser();
    const shop = await makeShop();
    const m = await makeMembership(player.id, shop.id);
    const cheat = await scored(player.id, 40);
    await scored(player.id, 12);
    await db().insert(gameProfiles).values({ userId: player.id, bestScore: 40 });
    const ledgerBefore = await db()
      .select({ n: count() })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.membershipId, m.id));
    const f = await gameFlag(player.id, cheat);
    await voidFraudFlagGameSession(owner, { flagId: f.id, note: NOTE, ip: IP });
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "void_requested",
    });
    await runFlagAction("game-void", { flagId: f.id }, owner, FIRST);
    const [s] = await db().select().from(gameSessions).where(eq(gameSessions.id, cheat));
    expect(s?.status).toBe("voided");
    const [p] = await db().select().from(gameProfiles).where(eq(gameProfiles.userId, player.id));
    expect(p?.bestScore).toBe(12);
    expect((await flagRow(f.id))?.resolution).toBe("session_voided");
    const ledgerAfter = await db()
      .select({ n: count() })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.membershipId, m.id));
    expect(ledgerAfter).toEqual(ledgerBefore);
  });

  it("`voidSessionBonus` is the one place bonus handling for a void lives, called from the void job only", () => {
    const home = readFileSync("src/server/services/fraud-void.ts", "utf8");
    const job = readFileSync("src/server/jobs/fraud-actions.ts", "utf8");
    expect(home.match(/export async function voidSessionBonus\(/g)).toHaveLength(1);
    expect(job.match(/voidSessionBonus\(/g)).toHaveLength(1);
    // No other file in src/ names it.
    const others = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => readFileSync(path.join("src", f), "utf8").includes("voidSessionBonus"))
      .map((f) => f.replaceAll("\\", "/"))
      .sort();
    expect(others).toEqual(["server/jobs/fraud-actions.ts", "server/services/fraud-void.ts"]);
  });

  it("the detail offers a void only for an open game flag naming its player and a session", async () => {
    const mod = await admin("moderator");
    const player = await makeUser();
    const session = await scored(player.id, 25);
    const withSession = await gameFlag(player.id, session);
    const noSession = await gameFlag(player.id, undefined);
    const noPlayer = await flag({
      rule: "game_score_implausible",
      entity: "game_session",
      entityId: newId(),
      details: { sessionId: newId() },
    });
    expect((await readFraudFlagDetail(mod, withSession.id)).fits.voidGameSession).toBe(true);
    expect((await readFraudFlagDetail(mod, noSession.id)).fits.voidGameSession).toBe(false);
    const orphan = await readFraudFlagDetail(mod, noPlayer.id);
    expect(orphan.subjectUserId).toBeNull();
    expect(orphan.fits.voidGameSession).toBe(false);
  });

  it("a void without a note keeps no note in the audit row; a failed void retries with no step-up", async () => {
    const owner = await admin("owner");
    const player = await makeUser();
    const session = await scored(player.id, 18);
    const f = await gameFlag(player.id, session);
    await voidFraudFlagGameSession(owner, { flagId: f.id, note: "  ", ip: IP });
    const [row] = await audits("fraud_flag.void_game_session", f.id);
    expect(row?.meta).toEqual({ rule: "game_score_pattern" });

    // As the worker leaves it after a void's last attempt failed (the guard keeps the pending state).
    const failed = await gameFlag(player.id, await scored(player.id, 19));
    await db()
      .update(fraudFlags)
      .set({ status: "confirmed", resolution: "action_failed", failedResolution: "void_requested" })
      .where(eq(fraudFlags.id, failed.id));
    const support = await admin("support");
    expect((await readFraudFlagDetail(support, failed.id)).fits.retry).toBe(true);
    const out = await retryFraudFlagAction(support, {
      flagId: failed.id,
      sessionId: undefined,
      ip: IP,
    });
    expect(out.resolution).toBe("void_requested");
    expect(await flagRow(failed.id)).toMatchObject({
      resolution: "void_requested",
      failedResolution: null,
    });
    expect(await jobsFor("game-void", failed.id)).toHaveLength(1);
  });
});

describe("[P4-08] fraud monitor: list filters and paging", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const listFlag = (shopId: string, rule: string, createdAt = new Date()) =>
    flag({ rule, entity: "device_month", entityId: newId(), shopId, createdAt, details: {} });
  const filtersOf = async (userId: string) => {
    const reads = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorId, userId), eq(auditLogs.action, "admin.read")))
      .orderBy(auditLogs.at, auditLogs.id);
    return reads.map((r) => (r.meta as { filters: string[] }).filters);
  };

  it("filters by rule and UK day range; unknown values fall back to the default view, never an error", async () => {
    const shop = await makeShop();
    const old = new Date(Date.now() - 10 * DAY_MS);
    const far = await listFlag(shop.id, "request_far_from_shop");
    const device = await listFlag(shop.id, "device_many_accounts", old);
    const mod = await admin("moderator");
    const ids = async (q: Parameters<typeof listFraudFlags>[1]) =>
      (await listFraudFlags(mod, { shopId: shop.id, ...q })).items.map((i) => i.id).sort();

    expect(await ids({ status: "bogus", rule: "request_far_from_shop" })).toEqual([far.id]);
    expect(await ids({ rule: "no_such_rule", from: "2026-13-45", to: "yesterday" })).toEqual(
      [far.id, device.id].sort(),
    );
    const today = londonDate(new Date());
    expect(await ids({ from: today, to: today })).toEqual([far.id]);
    expect(await ids({ to: londonDate(old) })).toEqual([device.id]);
    expect(await ids({ from: londonDate(old), to: londonDate(old) })).toEqual([device.id]);
    expect(await ids({ status: "dismissed" })).toEqual([]);

    expect(await filtersOf(mod.userId)).toEqual([
      ["status", "rule", "shop"],
      ["status", "shop"],
      ["status", "shop", "from", "to"],
      ["status", "shop", "to"],
      ["status", "shop", "from", "to"],
      ["status", "shop"],
    ]);
  });

  it("pages 50 at a time, newest first, with a cursor to the next page and none after the last", async () => {
    const shop = await makeShop();
    const base = Date.now() - 60 * 60 * 1000;
    const rows = await db()
      .insert(fraudFlags)
      .values(
        Array.from({ length: 51 }, (_, i) => ({
          rule: "device_many_accounts",
          entity: "device_month",
          entityId: newId(),
          shopId: shop.id,
          createdAt: new Date(base + i * 1000),
          details: {},
        })),
      )
      .returning({ id: fraudFlags.id });
    const support = await admin("support");
    const first = await listFraudFlags(support, { shopId: shop.id });
    expect(first.items).toHaveLength(50);
    expect(first.items[0]?.id).toBe(rows[50]?.id);
    expect(first.next).not.toBeNull();
    const second = await listFraudFlags(support, { shopId: shop.id, before: first.next ?? "" });
    expect(second.items.map((i) => i.id)).toEqual([rows[0]?.id]);
    expect(second.next).toBeNull();
    expect((await filtersOf(support.userId)).at(-1)).toEqual(["status", "shop", "page"]);
  });
});

describe("[P4-08] fraud monitor: refusals and edge cases", () => {
  it("a malformed flag id is NOT_FOUND for a read and a write, before any database work", async () => {
    const owner = await admin("owner");
    expect(await appError(() => readFraudFlagDetail(owner, "not-a-flag"))).toMatchObject({
      code: "NOT_FOUND",
      message: FRAUD_MESSAGES.notFound,
    });
    expect(
      (await appError(() => dismissFraudFlag(owner, { flagId: "1; drop", note: NOTE, ip: IP })))
        .code,
    ).toBe("NOT_FOUND");
  });

  it("notes: over 500 characters is refused; a confirm keeps a given note and omits a missing one", async () => {
    const w = await world();
    const support = await admin("support");
    const f = await receiptFlag(w);
    const long = await appError(() =>
      dismissFraudFlag(support, { flagId: f.id, note: "n".repeat(501), ip: IP }),
    );
    expect(long).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.noteTooLong });
    expect(long.fieldErrors?.["note"]).toEqual([FRAUD_MESSAGES.noteTooLong]);
    expect((await flagRow(f.id))?.status).toBe("open");

    await confirmFraudFlag(support, { flagId: f.id, note: ` ${NOTE}​ `, ip: IP });
    expect((await audits("fraud_flag.confirm", f.id))[0]?.meta).toEqual({
      rule: "award_to_team_member",
      note: NOTE,
    });
    const g = await staffFlag(w);
    await confirmFraudFlag(support, { flagId: g.id, ip: IP });
    expect((await audits("fraud_flag.confirm", g.id))[0]?.meta).toEqual({
      rule: "staff_customer_weekly",
    });
  });

  it("a reversal with no session to step up from is MFA_REQUIRED and nothing is kept", async () => {
    const w = await world();
    const owner = await admin("owner");
    const f = await receiptFlag(w);
    const err = await appError(() =>
      reverseFraudFlagAward(owner, {
        flagId: f.id,
        reason: "mistake",
        sessionId: undefined,
        ip: IP,
      }),
    );
    expect(err).toMatchObject({ code: "MFA_REQUIRED", message: FRAUD_MESSAGES.stepUp });
    expect(await flagRow(f.id)).toMatchObject({ status: "open", resolution: null });
    expect(await jobsFor("flag-reverse", f.id)).toHaveLength(0);
    expect(await audits("fraud_flag.reverse", f.id)).toHaveLength(0);
  });

  it("an admin demoted to moderator since the session began: the database refuses the action (FORBIDDEN)", async () => {
    const w = await world();
    const f = await receiptFlag(w);
    const u = await makeUser();
    await makeAdmin(u.id, "moderator");
    // The session still says support; the database's role is the one that counts.
    const stale = mintAdminScope({ userId: u.id, role: "support" });
    const sid = await grant(stale, f.id, "fraud-reverse");
    const err = await appError(() =>
      reverseFraudFlagAward(stale, { flagId: f.id, reason: "mistake", sessionId: sid, ip: IP }),
    );
    expect(err.code).toBe("FORBIDDEN");
    expect(await flagRow(f.id)).toMatchObject({ status: "open", resolution: null });
    expect(await jobsFor("flag-reverse", f.id)).toHaveLength(0);
  });

  it("suspend customer: a too-short reason is a field error; an account already blocked is a CONFLICT, the flag stays open", async () => {
    const w = await world();
    const support = await admin("support");
    const first = await staffFlag(w);
    const short = await appError(() =>
      suspendFraudFlagCustomer(support, { flagId: first.id, reason: "bad", ip: IP }),
    );
    expect(short.code).toBe("VALIDATION");
    expect(Object.keys(short.fieldErrors ?? {})).toEqual(["reason"]);
    expect(await audits("customer.block", w.customer.id)).toHaveLength(0);

    await suspendFraudFlagCustomer(support, { flagId: first.id, reason: REASON, ip: IP });
    const second = await staffFlag(w);
    const again = await appError(() =>
      suspendFraudFlagCustomer(support, { flagId: second.id, reason: REASON, ip: IP }),
    );
    expect(again).toMatchObject({
      code: "CONFLICT",
      message: ADMIN_CUSTOMER_MESSAGES.already,
    });
    expect(await flagRow(second.id)).toMatchObject({ status: "open", resolution: null });
    expect(
      await db().select().from(accountBlocks).where(eq(accountBlocks.userId, w.customer.id)),
    ).toHaveLength(1);
  });

  it("suspend staff: a flag that names no shop or no team member is refused before any step-up", async () => {
    const owner = await admin("owner");
    const f = await flag({ rule: "device_many_accounts", entity: "device_month", details: {} });
    const err = await appError(() =>
      suspendFraudFlagStaff(owner, { flagId: f.id, sessionId: undefined, ip: IP }),
    );
    expect(err).toMatchObject({ code: "VALIDATION", message: FRAUD_MESSAGES.noStaff });
    expect((await flagRow(f.id))?.status).toBe("open");
  });
});

describe("[P4-08] fraud monitor: rate limit on flag writes (SECURITY §6)", () => {
  it("60 writes an hour per admin, then RATE_LIMITED (counted before the flag is read)", async () => {
    const support = await admin("support");
    for (let i = 0; i < FRAUD_WRITE_LIMIT.max; i++) {
      expect(
        (await appError(() => dismissFraudFlag(support, { flagId: newId(), note: NOTE, ip: IP })))
          .code,
      ).toBe("NOT_FOUND");
    }
    const limited = await appError(() =>
      dismissFraudFlag(support, { flagId: newId(), note: NOTE, ip: IP }),
    );
    expect(limited.code).toBe("RATE_LIMITED");
  });
});

// The worker re-checks the role of the admin who asked, under that admin's own scope (no BYPASSRLS read first).
it("[P4-08] fraud monitor: a payload names a flag the asking admin can't see → refused, nothing moves", async () => {
  const w = await world();
  const f = await receiptFlag(w);
  const finance = await admin("finance");
  await expect(runFlagAction("reverse", { flagId: f.id }, finance, FIRST)).rejects.toThrow();
  expect((await flagRow(f.id))?.status).toBe("open");
  expect(await reversalRows(w.visit.receiptId)).toHaveLength(0);
});
