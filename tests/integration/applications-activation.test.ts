import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { addMonthsClamped, formatDay, invoiceNumber, type ActivationInput } from "@/lib/billing";
import { newId } from "@/lib/id";
import { addDays } from "@/lib/time";
import { consumeStepUp, storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  applications,
  auditLogs,
  invoices,
  loyaltyPrograms,
  nfcTags,
  outbox,
  payments,
  plans,
  shops,
  staffInvites,
} from "@/server/db/schema";
import { type AppError, isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { reissueOwnerInvite } from "@/server/repos/owner-invites";
import { activateApplication } from "@/server/services/application-activation";
import {
  addApplicationNote,
  APPLICATION_MESSAGES,
  listApplicationsPage,
  readApplicationDetail,
  rejectApplication,
  resendOwnerInvite,
} from "@/server/services/applications";
import {
  BILLING_MESSAGES,
  readInvoiceSettingsFor,
  readPlansPage,
  recordRenewal,
  saveInvoiceSettings,
} from "@/server/services/billing";
import { makeStaff, makeUser, setShopStatus } from "../fixtures/factories";
import {
  activate,
  activation,
  admin,
  IP,
  makeApplication,
  resendInviteAs,
  SETTINGS,
  setSettings,
  tagUid,
  today,
} from "../support/billing";

/**
 * P2-09 services (design: docs/phases/P2-09-design.md as amended by DECISIONS 2 Dec "P2-09 design" and 3 Dec
 * "P2-09 build"): activation all-or-nothing in one admin-scope transaction (step-up used last), gap-free invoice
 * numbers under concurrency, decide-once applications, renewals under the plan lock, invoice settings (H2), and
 * the audited admin reads (M6). The job handlers (PDF, mails) are step D; here only their outbox rows are checked.
 */
async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "THROWN";
  }
  return undefined;
}

async function errorOf(run: () => Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await run();
  } catch (err) {
    return isAppError(err) ? { code: err.code, message: err.message } : { code: "THROWN" };
  }
  return {};
}

const TABLES = [
  "shops",
  "nfc_tags",
  "loyalty_programs",
  "plans",
  "payments",
  "invoices",
  "staff_invites",
  "outbox",
] as const;

async function counter(): Promise<number> {
  const r = await db().execute<{ last: string | null }>(
    sql`SELECT (SELECT last FROM invoice_counter WHERE id = 1)::text AS last`,
  );
  const rows = (r as unknown as { rows?: { last: string | null }[] }).rows ?? r;
  return Number(rows[0]?.last ?? 0);
}

type Tally = Record<(typeof TABLES)[number] | "counter", number>;

async function tally(): Promise<Tally> {
  const count = async (table: string) => {
    const r = await db().execute<{ n: number }>(sql.raw(`SELECT count(*)::int AS n FROM ${table}`));
    const rows = (r as unknown as { rows?: { n: number }[] }).rows ?? r;
    return rows[0]?.n ?? 0;
  };
  const out = { counter: await counter() } as Tally;
  for (const t of TABLES) out[t] = await count(t);
  return out;
}

async function statusOf(applicationId: string): Promise<string | undefined> {
  const [row] = await db()
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, applicationId));
  return row?.status;
}

describe("[P2-09] activation, rejection, notes and reads", () => {
  let owner: AdminScope;
  let finance: AdminScope;
  let support: AdminScope;
  let moderator: AdminScope;

  beforeEach(async () => {
    owner = await admin("owner");
    finance = await admin("finance");
    support = await admin("support");
    moderator = await admin("moderator");
    await setSettings();
  });

  it("[P2-09] activation writes the shop, tag, programme v1, plan, payment, invoice, owner invite, outbox and audit rows in one go", async () => {
    const app = await makeApplication({ businessName: "Brew & Bloom Café" });
    const before = await counter();
    const sessionId = `sess-${newId()}`;
    const input = activation(app.id, {
      tagUid: "04:a1:b2:c3:d4:e5:f6",
      payment: { amountPence: 1900, method: "card", reference: null, paidOn: today() },
    });
    const done = await activate(finance, input, { sessionId });

    const [shop] = await db().select().from(shops).where(eq(shops.id, done.shopId));
    expect(shop).toMatchObject({
      status: "active",
      name: "Brew & Bloom Café",
      category: "cafe",
      town: "Camden",
      postcode: "NW1 7JR",
      slug: `brew-and-bloom-cafe-${done.shopCode.toLowerCase()}`,
    });
    expect(shop?.phone ?? null).toBeNull();
    const [appRow] = await db().select().from(applications).where(eq(applications.id, app.id));
    expect(appRow).toMatchObject({
      status: "approved",
      shopId: done.shopId,
      reviewedBy: finance.userId,
    });

    const tags = await db().select().from(nfcTags).where(eq(nfcTags.shopId, done.shopId));
    expect(tags.map((t) => t.tagUid)).toEqual(["04A1B2C3D4E5F6"]);
    const progs = await db()
      .select()
      .from(loyaltyPrograms)
      .where(eq(loyaltyPrograms.shopId, done.shopId));
    expect(progs).toHaveLength(1);
    expect(progs[0]).toMatchObject({
      version: 1,
      earnMode: "per_visit",
      createdBy: finance.userId,
    });

    const [plan] = await db().select().from(plans).where(eq(plans.shopId, done.shopId));
    expect(plan).toMatchObject({
      type: "monthly",
      startsOn: input.startsOn,
      expiresOn: input.expiresOn,
    });
    const pays = await db().select().from(payments).where(eq(payments.shopId, done.shopId));
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({
      kind: "activation",
      amountPence: 1900,
      method: "card",
      reference: null,
      paidOn: today(),
      periodStart: input.startsOn,
      periodEnd: input.expiresOn,
      recordedBy: finance.userId,
    });

    const [inv] = await db().select().from(invoices).where(eq(invoices.id, done.invoiceId));
    expect(inv?.seq).toBe(before + 1);
    expect(inv?.number).toBe(invoiceNumber(before + 1));
    expect(done.invoiceNumber).toBe(inv?.number);
    expect(inv).toMatchObject({
      shopId: done.shopId,
      paymentId: pays[0]?.id,
      issuedOn: today(),
      supplyDate: today(),
      totalPence: 1900,
      netPence: 1900,
      vatPence: null,
      vatRateBps: null,
      billingEmail: app.email,
      supplier: {
        name: SETTINGS.supplierName,
        address: SETTINGS.supplierAddress,
        companyNumber: "12345678",
      },
      customer: { legalName: "Brew & Bloom Café", address: "1 High Street, Camden, NW1 7JR" },
      pdfKey: null,
    });
    expect(inv?.supplier).not.toHaveProperty("vatNumber");
    expect(inv?.description).toMatch(/^Moz Rewards monthly plan, /);
    expect(await counter()).toBe(before + 1);

    const invites = await db()
      .select()
      .from(staffInvites)
      .where(eq(staffInvites.shopId, done.shopId));
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({
      id: done.inviteId,
      email: app.email,
      role: "owner",
      invitedBy: finance.userId,
      acceptedAt: null,
    });
    expect(invites[0]?.tokenHash).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const jobs = await db()
      .select({ queue: outbox.queue, jobName: outbox.jobName, payload: outbox.payload })
      .from(outbox)
      .where(
        sql`${outbox.payload}::text LIKE ${`%${done.invoiceId}%`} OR ${outbox.payload}::text LIKE ${`%${done.inviteId}%`}`,
      );
    expect(jobs.map((j) => `${j.queue}:${j.jobName}`).sort()).toEqual([
      "email:shop-activated",
      "pdf:invoice",
    ]);
    // No raw token anywhere in the outbox (the mail job mints the one it sends).
    expect(JSON.stringify(jobs)).not.toMatch(/token/i);

    const audits = await db()
      .select({ action: auditLogs.action, entityId: auditLogs.entityId, meta: auditLogs.meta })
      .from(auditLogs)
      .where(eq(auditLogs.actorId, finance.userId));
    const actions = audits.map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["application.activate", "payment.record", "invoice.issue"]),
    );
    expect(JSON.stringify(audits)).not.toContain(app.email);
    // The step-up grant was used up.
    expect(
      await consumeStepUp({
        sessionId,
        userId: finance.userId,
        applicationId: app.id,
        purpose: "shop-activate",
      }),
    ).toBe(false);
  });

  it("[P2-09] VAT lines appear only when the platform is VAT-registered (net + VAT = total)", async () => {
    await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
    const app = await makeApplication();
    const done = await activate(owner, activation(app.id));
    const [inv] = await db().select().from(invoices).where(eq(invoices.id, done.invoiceId));
    expect(inv).toMatchObject({
      totalPence: 1900,
      netPence: 1583,
      vatPence: 317,
      vatRateBps: 2000,
    });
    expect(inv?.supplier).toMatchObject({ vatNumber: "GB123456789" });
  });

  it("[P2-09] a lifetime plan has no expiry; the payment period is open-ended", async () => {
    const app = await makeApplication();
    const done = await activate(owner, activation(app.id, { plan: "lifetime", expiresOn: null }));
    const [plan] = await db().select().from(plans).where(eq(plans.shopId, done.shopId));
    expect(plan).toMatchObject({ type: "lifetime", expiresOn: null });
    const [pay] = await db().select().from(payments).where(eq(payments.shopId, done.shopId));
    expect(pay?.periodEnd).toBeNull();
  });

  it("[P2-09] without the step-up nothing is kept: the failure comes after every insert and rolls all of it back", async () => {
    const app = await makeApplication();
    const before = await tally();
    expect(await codeOf(() => activate(finance, activation(app.id), { grant: false }))).toBe(
      "MFA_REQUIRED",
    );
    expect(await tally()).toEqual(before);
    expect(await statusOf(app.id)).toBe("pending");
    // A grant for another application doesn't count.
    const other = await makeApplication();
    const sessionId = `sess-${newId()}`;
    await storeStepUpGrant({
      sessionId,
      userId: finance.userId,
      applicationId: other.id,
      purpose: "shop-activate",
    });
    expect(
      await codeOf(() =>
        activateApplication(finance, { ...activation(app.id), sessionId, ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    expect(
      await codeOf(() =>
        activateApplication(finance, { ...activation(app.id), sessionId: undefined, ip: IP }),
      ),
    ).toBe("REAUTH_REQUIRED");
    expect(await tally()).toEqual(before);
  });

  it("[P2-09] a duplicate NFC tag mid-way rolls back the whole activation: no shop, plan, payment, invoice, invite or outbox row; counter unchanged", async () => {
    const first = await makeApplication();
    const uid = tagUid();
    await activate(owner, activation(first.id, { tagUid: uid }));
    const app = await makeApplication();
    const before = await tally();
    const err = await errorOf(() => activate(finance, activation(app.id, { tagUid: uid })));
    expect(err).toEqual({ code: "VALIDATION", message: APPLICATION_MESSAGES.tagTaken });
    expect(await tally()).toEqual(before);
    expect(await statusOf(app.id)).toBe("pending");
    // Not a tag ID at all: refused before anything is written.
    expect(await codeOf(() => activate(finance, activation(app.id, { tagUid: "not-a-tag" })))).toBe(
      "VALIDATION",
    );
    expect(await tally()).toEqual(before);
  });

  it("[P2-09] an application is activated once: a second activation and two admins at once give one shop", async () => {
    const app = await makeApplication();
    await activate(owner, activation(app.id));
    const again = await errorOf(() => activate(finance, activation(app.id)));
    expect(again).toEqual({ code: "CONFLICT", message: APPLICATION_MESSAGES.handled });

    const race = await makeApplication();
    const owner2 = await admin("owner");
    const before = await tally();
    const results = await Promise.allSettled([
      activate(finance, activation(race.id)),
      activate(owner2, activation(race.id)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected");
    expect(isAppError(lost?.reason) && lost.reason.code).toBe("CONFLICT");
    const after = await tally();
    expect(after.shops - before.shops).toBe(1);
    expect(after.invoices - before.invoices).toBe(1);
    expect(after.counter - before.counter).toBe(1);
  });

  it("[P2-09] only admin owner/finance activate; support and moderators are refused with nothing written", async () => {
    const app = await makeApplication();
    const before = await tally();
    expect(await codeOf(() => activate(support, activation(app.id)))).toBe("FORBIDDEN");
    expect(await codeOf(() => activate(moderator, activation(app.id)))).toBe("FORBIDDEN");
    expect(await tally()).toEqual(before);
    expect(await statusOf(app.id)).toBe("pending");
  });

  it("[P2-09] activation refusals: no invoice details, an admin's email, bad dates, a future paid date", async () => {
    // No invoice details yet.
    await db().execute(sql`DELETE FROM invoice_settings`);
    const app = await makeApplication();
    expect(await errorOf(() => activate(owner, activation(app.id)))).toEqual({
      code: "VALIDATION",
      message: BILLING_MESSAGES.settingsMissing,
    });
    await setSettings();

    const adminEmail = `admin-${newId().slice(-8)}@example.com`;
    await admin("support", adminEmail);
    const adminApp = await makeApplication({ email: adminEmail });
    expect(await errorOf(() => activate(owner, activation(adminApp.id)))).toEqual({
      code: "VALIDATION",
      message: APPLICATION_MESSAGES.adminEmail,
    });
    expect(await statusOf(adminApp.id)).toBe("pending");

    const before = await tally();
    expect(
      await codeOf(() =>
        activate(
          owner,
          activation(app.id, {
            payment: {
              amountPence: 1900,
              method: "cash",
              reference: null,
              paidOn: addDays(today(), 1),
            },
          }),
        ),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() => activate(owner, activation(app.id, { startsOn: addDays(today(), 31) }))),
    ).toBe("VALIDATION");
    expect(await codeOf(() => activate(owner, activation(app.id, { plan: "lifetime" })))).toBe(
      "VALIDATION",
    );
    expect(
      await codeOf(() =>
        activate(owner, activation(app.id, { expiresOn: addMonthsClamped(today(), 14) })),
      ),
    ).toBe("VALIDATION");
    expect(await tally()).toEqual(before);
    expect(await statusOf(app.id)).toBe("pending");
  });

  it("[P2-09] reject: owner/support only, reason 10–500, decided once; activation after a rejection and rejection after an activation are refused", async () => {
    const app = await makeApplication();
    expect(
      await codeOf(() =>
        rejectApplication(finance, { applicationId: app.id, reason: "Not a UK business.", ip: IP }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(() =>
        rejectApplication(moderator, {
          applicationId: app.id,
          reason: "Not a UK business.",
          ip: IP,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(() =>
        rejectApplication(support, { applicationId: app.id, reason: "too short", ip: IP }),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        rejectApplication(support, { applicationId: app.id, reason: "x".repeat(501), ip: IP }),
      ),
    ).toBe("VALIDATION");
    await rejectApplication(support, {
      applicationId: app.id,
      reason: "  Not a UK business, sorry.  ",
      ip: IP,
    });
    const [row] = await db().select().from(applications).where(eq(applications.id, app.id));
    expect(row).toMatchObject({
      status: "rejected",
      rejectionReason: "Not a UK business, sorry.",
      reviewedBy: support.userId,
    });
    const mails = await db()
      .select({ jobName: outbox.jobName })
      .from(outbox)
      .where(sql`${outbox.queue} = 'email' AND ${outbox.payload}::text LIKE ${`%${app.id}%`}`);
    expect(mails.map((m) => m.jobName)).toEqual(["application-rejected"]);
    const [audit] = await db()
      .select({ action: auditLogs.action, meta: auditLogs.meta })
      .from(auditLogs)
      .where(sql`${auditLogs.action} = 'application.reject' AND ${auditLogs.entityId} = ${app.id}`);
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit)).not.toContain("UK business");

    expect(
      await errorOf(() =>
        rejectApplication(owner, {
          applicationId: app.id,
          reason: "Changed my mind here.",
          ip: IP,
        }),
      ),
    ).toEqual({
      code: "CONFLICT",
      message: APPLICATION_MESSAGES.handled,
    });
    expect(await codeOf(() => activate(owner, activation(app.id)))).toBe("CONFLICT");

    const activated = await makeApplication();
    await activate(owner, activation(activated.id));
    expect(
      await codeOf(() =>
        rejectApplication(owner, {
          applicationId: activated.id,
          reason: "Rejecting it after all.",
          ip: IP,
        }),
      ),
    ).toBe("CONFLICT");
    expect(await statusOf(activated.id)).toBe("approved");
    expect(
      await codeOf(() =>
        rejectApplication(owner, {
          applicationId: newId(),
          reason: "No such application.",
          ip: IP,
        }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("[P2-09] notes (≤ 2000) and the audited reads: detail and list write an admin.read row; moderators see nothing", async () => {
    const app = await makeApplication();
    await addApplicationNote(finance, {
      applicationId: app.id,
      body: "  Called them, all fine.  ",
      ip: IP,
    });
    expect(
      await codeOf(() =>
        addApplicationNote(support, { applicationId: app.id, body: "x".repeat(2001), ip: IP }),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        addApplicationNote(support, { applicationId: app.id, body: "   ", ip: IP }),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        addApplicationNote(moderator, { applicationId: app.id, body: "Hello there", ip: IP }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(() =>
        addApplicationNote(owner, { applicationId: newId(), body: "Hello there", ip: IP }),
      ),
    ).toBe("NOT_FOUND");

    const reads = async () =>
      (
        await db()
          .select({ id: auditLogs.id })
          .from(auditLogs)
          .where(
            sql`${auditLogs.action} = 'admin.read' AND ${auditLogs.actorId} = ${support.userId}`,
          )
      ).length;
    const r0 = await reads();
    const detail = await readApplicationDetail(support, app.id);
    expect(detail.application).toMatchObject({ id: app.id, email: app.email, status: "pending" });
    expect(detail.notes.map((n) => n.body)).toEqual(["Called them, all fine."]);
    expect(await reads()).toBe(r0 + 1);
    // P5-14 (item 373): the Shop Terms version agreed to; none on an application from before versions.
    expect(detail.application.termsVersion).toBeNull();
    await db()
      .update(applications)
      .set({ termsVersion: "2027-01-01" })
      .where(eq(applications.id, app.id));
    expect((await readApplicationDetail(support, app.id)).application.termsVersion).toBe(
      "2027-01-01",
    );
    expect(await codeOf(() => readApplicationDetail(support, newId()))).toBe("NOT_FOUND");
    expect(await codeOf(() => readApplicationDetail(moderator, app.id))).toBe("FORBIDDEN");

    const page = await listApplicationsPage(support, { status: "pending", after: null });
    expect(page.items.some((i) => i.id === app.id)).toBe(true);
    expect(page.counts.pending).toBeGreaterThanOrEqual(1);
    expect(
      await codeOf(() => listApplicationsPage(moderator, { status: "pending", after: null })),
    ).toBe("FORBIDDEN");
  });
});

describe("[P2-09] the admin pages' reads", () => {
  let owner: AdminScope;
  let support: AdminScope;
  let finance: AdminScope;
  let moderator: AdminScope;

  beforeEach(async () => {
    owner = await admin("owner");
    support = await admin("support");
    finance = await admin("finance");
    moderator = await admin("moderator");
    await setSettings();
  });

  it("[P2-09] keyset paging keeps microseconds: applications a few µs apart are each listed exactly once", async () => {
    const made: string[] = [];
    for (let i = 0; i < 30; i++) made.push((await makeApplication()).id);
    // The same millisecond, microseconds apart (a JS Date cursor would skip rows here).
    await db().execute(sql`
      UPDATE applications SET created_at = '2026-12-01 10:00:00.123000+00'::timestamptz + (random_us || ' microseconds')::interval
      FROM (SELECT id AS aid, (row_number() OVER ())::int * 7 AS random_us FROM applications WHERE id = ANY(string_to_array(${made.join(",")}, ',')::uuid[])) t
      WHERE applications.id = t.aid`);
    const seen: string[] = [];
    let after: { at: string; id: string } | null = null;
    for (let guard = 0; guard < 20; guard++) {
      const page = await listApplicationsPage(support, { status: "pending", after });
      seen.push(...page.items.map((i) => i.id));
      if (!page.next) break;
      after = page.next;
    }
    const ours = seen.filter((id) => made.includes(id));
    expect(ours).toHaveLength(made.length);
    expect(new Set(ours).size).toBe(made.length);
  });

  it("[P2-09] an approved application's detail names its shop; the plan only for owner/finance (RLS)", async () => {
    const app = await makeApplication();
    const done = await activate(owner, activation(app.id));
    const asOwner = await readApplicationDetail(owner, app.id);
    expect(asOwner.shop).toMatchObject({
      id: done.shopId,
      shopCode: done.shopCode,
      planType: "monthly",
    });
    expect(asOwner.shop?.expiresOn).toBeTruthy();
    const asSupport = await readApplicationDetail(support, app.id);
    expect(asSupport.shop).toMatchObject({
      id: done.shopId,
      shopCode: done.shopCode,
      planType: null,
    });
    const pending = await makeApplication();
    expect((await readApplicationDetail(owner, pending.id)).shop).toBeNull();
  });

  it("[P2-09] M5: admin owner/support re-send the owner invite while the shop has no active owner; finance and moderators can't", async () => {
    const app = await makeApplication();
    const done = await activate(finance, activation(app.id));
    const detail = await readApplicationDetail(support, app.id);
    expect(detail.ownerInvite).toMatchObject({ id: done.inviteId, email: app.email, sendCount: 1 });
    const queued = async () =>
      (
        await db()
          .select({ scopeUserId: outbox.scopeUserId })
          .from(outbox)
          .where(
            sql`${outbox.jobName} = 'shop-activated' AND ${outbox.payload} -> 'data' ->> 'inviteId' = ${done.inviteId}`,
          )
      ).map((r) => r.scopeUserId);
    expect(await queued()).toEqual([finance.userId]);

    for (const who of [support, owner]) {
      expect(await resendInviteAs(who, app.id)).toEqual({
        queued: true,
      });
    }
    // Each re-send queues the activation mail as that admin (the job mints the new token) and is audited.
    expect((await queued()).sort()).toEqual([finance.userId, support.userId, owner.userId].sort());
    const audited = await db()
      .select({ actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(
        sql`${auditLogs.action} = 'shop.owner_invite_resend' AND ${auditLogs.entityId} = ${done.inviteId}`,
      );
    expect(audited.map((r) => r.actorId).sort()).toEqual([support.userId, owner.userId].sort());

    // [P5-14] At the most sends one invite may have, the admin hears it, nothing is queued and a job sends nothing.
    await db().execute(sql`UPDATE staff_invites SET send_count = 50 WHERE id = ${done.inviteId}`);
    const before = (await queued()).length;
    expect(await errorOf(() => resendInviteAs(owner, app.id))).toEqual({
      code: "CONFLICT",
      message: APPLICATION_MESSAGES.inviteSendsUsed,
    });
    expect(await queued()).toHaveLength(before);
    expect(
      await transaction(owner, (tx) =>
        reissueOwnerInvite(owner, tx, done.inviteId, "0".repeat(64)),
      ),
    ).toBeNull();
    await db().execute(sql`UPDATE staff_invites SET send_count = 3 WHERE id = ${done.inviteId}`);

    // Finance and moderators never re-send from the page; nothing is queued for them.
    expect(await codeOf(() => resendInviteAs(finance, app.id))).toBe("FORBIDDEN");
    expect(await codeOf(() => resendInviteAs(moderator, app.id))).toBe("FORBIDDEN");
    // An unknown application, a pending one and a rejected one: nothing to re-send.
    expect(await codeOf(() => resendInviteAs(owner, newId()))).toBe("NOT_FOUND");
    const pending = await makeApplication();
    expect(await errorOf(() => resendInviteAs(owner, pending.id))).toEqual({
      code: "CONFLICT",
      message: APPLICATION_MESSAGES.noOpenInvite,
    });
    // Once the owner has joined, the invite is no longer re-sendable, and the page offers nothing.
    const ownerUser = await makeUser();
    await makeStaff(done.shopId, ownerUser.id, "owner");
    expect((await readApplicationDetail(owner, app.id)).ownerInvite).toBeNull();
    expect(await errorOf(() => resendInviteAs(support, app.id))).toEqual({
      code: "CONFLICT",
      message: APPLICATION_MESSAGES.noOpenInvite,
    });
    expect(await queued()).toHaveLength(3);
  });

  it("[P5-14] M5: no fresh code of this admin, session and application, no re-send: nothing queued or audited", async () => {
    const app = await makeApplication();
    const other = await makeApplication();
    const done = await activate(finance, activation(app.id));
    const sessionId = `sess-${newId()}`;
    const mine = { sessionId, userId: support.userId, applicationId: app.id };
    const send = (over: { sessionId?: string | undefined } = {}) =>
      resendOwnerInvite(support, { applicationId: app.id, sessionId, ip: IP, ...over });
    const kept = async () => ({
      queued: (
        await db()
          .select({ id: outbox.id })
          .from(outbox)
          .where(sql`${outbox.payload} -> 'data' ->> 'inviteId' = ${done.inviteId}`)
      ).length,
      audited: (
        await db()
          .select({ id: auditLogs.id })
          .from(auditLogs)
          .where(
            sql`${auditLogs.action} = 'shop.owner_invite_resend' AND ${auditLogs.entityId} = ${done.inviteId}`,
          )
      ).length,
    });
    const refused = { code: "MFA_REQUIRED", message: APPLICATION_MESSAGES.stepUp };

    expect(await errorOf(() => send())).toEqual(refused);
    expect(await codeOf(() => send({ sessionId: undefined }))).toBe("REAUTH_REQUIRED");
    // A grant for another application, another admin, another session or the activation is not this one.
    await storeStepUpGrant({ ...mine, applicationId: other.id, purpose: "owner-invite" });
    await storeStepUpGrant({ ...mine, userId: owner.userId, purpose: "owner-invite" });
    await storeStepUpGrant({ ...mine, sessionId: `sess-${newId()}`, purpose: "owner-invite" });
    await storeStepUpGrant({ ...mine, purpose: "shop-activate" });
    expect(await errorOf(() => send())).toEqual(refused);
    expect(await kept()).toEqual({ queued: 1, audited: 0 });

    // One code, one re-send.
    await storeStepUpGrant({ ...mine, purpose: "owner-invite" });
    expect(await send()).toEqual({ queued: true });
    expect(await errorOf(() => send())).toEqual(refused);
    expect(await kept()).toEqual({ queued: 2, audited: 1 });
  });
});

describe("[P2-09] renewals, invoice numbering and invoice settings", () => {
  let owner: AdminScope;
  let finance: AdminScope;

  beforeEach(async () => {
    owner = await admin("owner");
    finance = await admin("finance");
    await setSettings();
  });

  async function activeShop(over: Partial<ActivationInput> = {}, by: AdminScope = owner) {
    const app = await makeApplication();
    const done = await activate(by, activation(app.id, over));
    return { ...done, email: app.email };
  }

  const renewal = (shopId: string, months = 1, paidOn = today(), requestId = randomUUID()) => ({
    shopId,
    requestId,
    months,
    payment: { amountPence: 1900, method: "bank_transfer" as const, reference: "RENEW", paidOn },
  });

  it("[P2-16] activation and renewal check the paid date against the clock they are given (ENGINEERING §8)", async () => {
    // A day earlier than the real one: today's payment is "in the future" for that clock, whatever the wall says.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const app = await makeApplication();
    const early = await activate(owner, activation(app.id), { now: yesterday }).catch(
      (e: unknown) => e,
    );
    expect((early as AppError).fieldErrors?.["paidOn"]).toBeDefined();
    const { shopId } = await activeShop();
    const renewal1 = await recordRenewal(owner, { ...renewal(shopId), ip: IP }, yesterday).catch(
      (e: unknown) => e,
    );
    expect((renewal1 as AppError).fieldErrors?.["paidOn"]).toBeDefined();
  });

  it("[P2-09] 20 parallel activations and renewals take 20 consecutive invoice numbers; a rolled-back activation leaves no gap", async () => {
    const renewing = [];
    for (let i = 0; i < 10; i++) renewing.push(await activeShop());
    const apps = [];
    for (let i = 0; i < 10; i++) apps.push(await makeApplication());
    // One admin per operation: the action's per-admin rate limit isn't what this measures.
    const actors = await Promise.all(
      Array.from({ length: 20 }, (_, i) => admin(i % 2 ? "owner" : "finance")),
    );
    const before = await counter();
    const results = await Promise.all([
      ...apps.map((a, i) => activate(actors[i] as AdminScope, activation(a.id))),
      ...renewing.map((s, i) =>
        recordRenewal(actors[10 + i] as AdminScope, { ...renewal(s.shopId), ip: IP }),
      ),
    ]);
    const seqs = (
      await db()
        .select({ seq: invoices.seq, number: invoices.number })
        .from(invoices)
        .where(sql`${invoices.seq} > ${before}`)
    ).map((r) => {
      expect(r.number).toBe(invoiceNumber(r.seq));
      return r.seq;
    });
    expect(seqs.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => before + 1 + i),
    );
    expect(new Set(results.map((r) => r.invoiceNumber)).size).toBe(20);
    expect(await counter()).toBe(before + 20);

    // A rolled-back activation gives its number back: the next invoice is the very next number.
    const failed = await makeApplication();
    expect(await codeOf(() => activate(owner, activation(failed.id), { grant: false }))).toBe(
      "MFA_REQUIRED",
    );
    expect(await counter()).toBe(before + 20);
    const next = await activate(owner, activation(failed.id));
    expect(next.invoiceNumber).toBe(invoiceNumber(before + 21));
  });

  it("[P2-09] a renewal re-sent with the same request id (retry, double submit) records it once (CR-H1)", async () => {
    const shop = await activeShop();
    const [p0] = await db().select().from(plans).where(eq(plans.shopId, shop.shopId));
    const once = renewal(shop.shopId, 2);
    const first = await recordRenewal(finance, { ...once, ip: IP });
    const again = await recordRenewal(finance, { ...once, ip: IP });
    expect(again).toMatchObject({
      paymentId: first.paymentId,
      invoiceId: first.invoiceId,
      invoiceNumber: first.invoiceNumber,
      expiresOn: first.expiresOn,
    });
    // Two at once with a fresh id: the second waits on the plan's row lock, then finds the first.
    const twin = renewal(shop.shopId, 1);
    const [a, b] = await Promise.all([
      recordRenewal(finance, { ...twin, ip: IP }),
      recordRenewal(owner, { ...twin, ip: IP }),
    ]);
    expect(b.paymentId).toBe(a.paymentId);
    const [p1] = await db().select().from(plans).where(eq(plans.shopId, shop.shopId));
    expect(p1?.expiresOn).toBe(addMonthsClamped(p0?.expiresOn ?? "", 3));
    const pays = await db().select().from(payments).where(eq(payments.shopId, shop.shopId));
    expect(pays.filter((p) => p.kind === "renewal")).toHaveLength(2);
    const invs = await db().select().from(invoices).where(eq(invoices.shopId, shop.shopId));
    expect(invs).toHaveLength(3); // activation + two renewals
    // The same id for another shop is refused, never answered with the first shop's renewal.
    const other = await activeShop();
    expect(
      await codeOf(() => recordRenewal(finance, { ...once, shopId: other.shopId, ip: IP })),
    ).toBe("CONFLICT");
  });

  it("[P5-14] a retry with corrected details says what was recorded, never that the correction was", async () => {
    const shop = await activeShop();
    const once = renewal(shop.shopId, 2);
    const first = await recordRenewal(finance, { ...once, ip: IP });
    const corrected = [
      { ...once, payment: { ...once.payment, amountPence: 2_000 } },
      { ...once, months: 3 },
      { ...once, payment: { ...once.payment, reference: "OTHER" } },
      { ...once, payment: { ...once.payment, method: "cash" as const } },
      { ...once, payment: { ...once.payment, shownCurrency: "SAR" as const } },
      { ...once, payment: { ...once.payment, paidOn: addMonthsClamped(today(), -1) } },
    ];
    for (const retry of corrected) {
      const err = await recordRenewal(finance, { ...retry, ip: IP }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "CONFLICT" });
      expect((err as AppError).message).toContain(`£19.00 paid on ${formatDay(today())}`);
      expect((err as AppError).message).toContain(first.invoiceNumber);
    }
    const pays = await db().select().from(payments).where(eq(payments.shopId, shop.shopId));
    expect(pays.filter((p) => p.kind === "renewal")).toHaveLength(1);
  });

  it("[P2-09] renewal extends a live plan from its expiry and an expired plan from today; one payment and invoice each", async () => {
    const live = await activeShop();
    const [p0] = await db().select().from(plans).where(eq(plans.shopId, live.shopId));
    const r1 = await recordRenewal(finance, { ...renewal(live.shopId, 3), ip: IP });
    expect(r1).toMatchObject({
      previousExpiry: p0?.expiresOn,
      expiresOn: addMonthsClamped(p0?.expiresOn ?? "", 3),
    });
    const [p1] = await db().select().from(plans).where(eq(plans.shopId, live.shopId));
    expect(p1?.expiresOn).toBe(r1.expiresOn);

    const lapsed = await activeShop({
      startsOn: addDays(today(), -30),
      expiresOn: addDays(today(), -1),
    });
    const r2 = await recordRenewal(owner, { ...renewal(lapsed.shopId, 1), ip: IP });
    expect(r2).toMatchObject({ periodStart: today(), expiresOn: addMonthsClamped(today(), 1) });
    const pays = await db().select().from(payments).where(eq(payments.shopId, lapsed.shopId));
    const renewalPay = pays.find((p) => p.kind === "renewal");
    expect(renewalPay).toMatchObject({
      periodStart: today(),
      periodEnd: r2.expiresOn,
      recordedBy: owner.userId,
    });
    const [inv] = await db().select().from(invoices).where(eq(invoices.id, r2.invoiceId));
    expect(inv).toMatchObject({
      paymentId: renewalPay?.id,
      totalPence: 1900,
      billingEmail: lapsed.email,
    });
    const jobs = await db()
      .select({ jobName: outbox.jobName })
      .from(outbox)
      .where(sql`${outbox.queue} = 'pdf' AND ${outbox.payload}::text LIKE ${`%${r2.invoiceId}%`}`);
    expect(jobs.map((j) => j.jobName)).toEqual(["invoice"]);
    const audits = await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.actorId, owner.userId));
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["plan.renew", "payment.record", "invoice.issue"]),
    );

    // The invoice goes to the shop's active owner once there is one.
    const ownerUser = await makeUser({ password: null });
    await makeStaff(lapsed.shopId, ownerUser.id, "owner");
    const r3 = await recordRenewal(owner, { ...renewal(lapsed.shopId, 1), ip: IP });
    const [inv3] = await db().select().from(invoices).where(eq(invoices.id, r3.invoiceId));
    expect(inv3?.billingEmail).toBe(ownerUser.email);
  });

  it("[P2-09] renewal refusals: lifetime plan, closed shop, months out of range, future paid date, support/moderator; nothing written", async () => {
    const lifetime = await activeShop({ plan: "lifetime", expiresOn: null });
    const monthly = await activeShop();
    const support = await admin("support");
    const moderator = await admin("moderator");
    const before = await tally();
    expect(
      await errorOf(() => recordRenewal(finance, { ...renewal(lifetime.shopId), ip: IP })),
    ).toEqual({
      code: "VALIDATION",
      message: BILLING_MESSAGES.lifetime,
    });
    expect(
      await codeOf(() => recordRenewal(finance, { ...renewal(monthly.shopId, 13), ip: IP })),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() => recordRenewal(finance, { ...renewal(monthly.shopId, 0), ip: IP })),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        recordRenewal(finance, { ...renewal(monthly.shopId, 1, addDays(today(), 1)), ip: IP }),
      ),
    ).toBe("VALIDATION");
    expect(await codeOf(() => recordRenewal(support, { ...renewal(monthly.shopId), ip: IP }))).toBe(
      "FORBIDDEN",
    );
    expect(
      await codeOf(() => recordRenewal(moderator, { ...renewal(monthly.shopId), ip: IP })),
    ).toBe("FORBIDDEN");
    expect(await codeOf(() => recordRenewal(finance, { ...renewal(newId()), ip: IP }))).toBe(
      "NOT_FOUND",
    );
    await setShopStatus(monthly.shopId, "closed");
    expect(
      await errorOf(() => recordRenewal(finance, { ...renewal(monthly.shopId), ip: IP })),
    ).toEqual({
      code: "VALIDATION",
      message: BILLING_MESSAGES.closed,
    });
    expect(await tally()).toEqual(before);
  });

  it("[P2-09] invoice settings: admin owner saves (validated, audited); finance reads; others refused", async () => {
    const support = await admin("support");
    expect(await codeOf(() => saveInvoiceSettings(finance, SETTINGS, IP))).toBe("FORBIDDEN");
    expect(await codeOf(() => saveInvoiceSettings(support, SETTINGS, IP))).toBe("FORBIDDEN");
    expect(
      await codeOf(() =>
        saveInvoiceSettings(
          owner,
          { ...SETTINGS, vatRegistered: true, vatNumber: "123", vatRateBps: 2000 },
          IP,
        ),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        saveInvoiceSettings(
          owner,
          { ...SETTINGS, vatRegistered: true, vatNumber: "GB123456789", vatRateBps: null },
          IP,
        ),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() => saveInvoiceSettings(owner, { ...SETTINGS, companyNumber: "123" }, IP)),
    ).toBe("VALIDATION");
    // Not registered: any VAT fields sent are dropped.
    await saveInvoiceSettings(
      owner,
      { ...SETTINGS, companyNumber: "sc123456", vatNumber: "GB123456789", vatRateBps: 2000 },
      IP,
    );
    const read = await readInvoiceSettingsFor(finance);
    expect(read).toMatchObject({
      companyNumber: "SC123456",
      vatRegistered: false,
      vatNumber: null,
      vatRateBps: null,
    });
    expect(await codeOf(() => readInvoiceSettingsFor(support))).toBe("FORBIDDEN");
    const [audit] = await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(
        sql`${auditLogs.action} = 'invoice_settings.save' AND ${auditLogs.actorId} = ${owner.userId}`,
      );
    expect(audit).toBeDefined();
  });

  it("[P2-09] Plans & payments page: owner/finance read plans and invoices through an audited read; support refused", async () => {
    const shop = await activeShop();
    const page = await readPlansPage(finance, { type: null, page: 0 });
    expect(page.plans.some((p) => p.shopId === shop.shopId)).toBe(true);
    expect(page.invoices.some((i) => i.id === shop.invoiceId)).toBe(true);
    const monthlyOnly = await readPlansPage(finance, { type: "lifetime", page: 0 });
    expect(monthlyOnly.plans.every((p) => p.type === "lifetime")).toBe(true);
    const support = await admin("support");
    expect(await codeOf(() => readPlansPage(support, { type: null, page: 0 }))).toBe("FORBIDDEN");
    const reads = await db()
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(sql`${auditLogs.action} = 'admin.read' AND ${auditLogs.actorId} = ${finance.userId}`);
    expect(reads.length).toBe(2);
  });
});
