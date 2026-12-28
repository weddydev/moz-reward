import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, invoices, outbox, staffInvites } from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import {
  sendApplicationRejected,
  sendInvoiceIssued,
  sendShopActivated,
} from "@/server/jobs/billing-mail";
import { renderInvoiceJob } from "@/server/jobs/invoice-pdf-job";
import { withScope } from "@/server/repos/_base";
import { readOwnerInvitePlan } from "@/server/repos/owner-invites";
import { inviteTokenHash } from "@/server/security/invite-token";
import { rejectApplication } from "@/server/services/applications";
import { makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { activate, activation, admin, IP, makeApplication, setSettings } from "../support/billing";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";
import { pdfPageText } from "../support/pdf-render";
import { ensureBucket } from "../support/storage";

const alerts = vi.hoisted(() => ({ opsAlert: vi.fn() }));
vi.mock("@/server/security/alert", async (original) => ({
  ...(await original<object>()),
  opsAlert: alerts.opsAlert,
}));

// The download routes read the session through next/headers: outside a request there is none.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { GET: adminInvoice } = await import("@/app/api/admin/invoices/[id]/route");
const { GET: shopInvoice } = await import("@/app/api/shops/[shopId]/invoices/[id]/route");

/**
 * P2-09 step D (design docs/phases/P2-09-design.md "Invoice PDF job", "Downloads", "Limits"; DECISIONS 2 Dec
 * "P2-09 design" M4/M5 + LOW, 3 Dec "P2-09 build" (1)): the `pdf:invoice` job under the issuing admin's scope, the
 * invoice's one mail, the activation mail's fresh invite token, the rejection mail, and both download routes.
 */

beforeAll(async () => {
  await ensureBucket();
});

const invoiceRow = async (id: string) => {
  const [row] = await db().select().from(invoices).where(eq(invoices.id, id));
  if (!row) throw new Error("no invoice");
  return row;
};

const outboxFor = (queue: string, job: string, key: string, value: string) =>
  db()
    .select({ scopeKind: outbox.scopeKind, payload: outbox.payload })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, queue),
        eq(outbox.jobName, job),
        sql`${outbox.payload} -> 'data' ->> ${key} = ${value}`,
      ),
    );

const auditActions = async (entityId: string): Promise<string[]> =>
  (
    await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, entityId))
  ).map((r) => r.action);

const principal = (userId: string): Promise<Principal | null> =>
  loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });

describe("[P2-09] invoice PDF job, mails and downloads", () => {
  let owner: AdminScope;
  let finance: AdminScope;
  let support: AdminScope;

  beforeEach(async () => {
    owner = await admin("owner");
    finance = await admin("finance");
    support = await admin("support");
    await setSettings();
  });

  async function activated(by: AdminScope = finance, amountPence = 2999) {
    const app = await makeApplication();
    const input = activation(app.id);
    const done = await activate(by, { ...input, payment: { ...input.payment, amountPence } });
    return { ...done, email: app.email, applicationId: app.id };
  }

  it("[P2-09] pdf:invoice renders under the issuing admin, records the key and queues the invoice mail once", async () => {
    const a = await activated();
    const before = await invoiceRow(a.invoiceId);
    expect(before.pdfKey).toBeNull();

    const first = await renderInvoiceJob({ invoiceId: a.invoiceId }, finance);
    expect(first).toMatchObject({ invoiceId: a.invoiceId, mailQueued: true });
    const key = `invoices/${a.shopId}/${a.invoiceId}.pdf`;
    const stored = await privateStorage.get(key);
    const text = await pdfPageText(stored?.body ?? Buffer.alloc(0));
    for (const field of [
      a.invoiceNumber,
      "Moz Rewards Ltd",
      "Company no. 12345678",
      "1 High Street, Camden, NW1 7JR",
      "£29.99",
    ]) {
      expect(text).toContain(field);
    }
    expect(text).not.toMatch(/VAT/);

    const after = await invoiceRow(a.invoiceId);
    expect(after.pdfKey).toBe(key);
    expect(after.pdfReadyAt).toBeInstanceOf(Date);
    expect(after.emailedAt).toBeInstanceOf(Date);
    expect(await outboxFor("email", "invoice-issued", "invoiceId", a.invoiceId)).toEqual([
      { scopeKind: "system", payload: { v: 1, data: { invoiceId: a.invoiceId } } },
    ]);

    // A retry (or a re-run from the admin download) renders again but never queues a second mail; the legal row,
    // its number and its first PDF time are kept.
    const retry = await renderInvoiceJob({ invoiceId: a.invoiceId }, owner);
    expect(retry).toMatchObject({ mailQueued: false });
    expect(await outboxFor("email", "invoice-issued", "invoiceId", a.invoiceId)).toHaveLength(1);
    const kept = await invoiceRow(a.invoiceId);
    expect(kept).toMatchObject({
      number: before.number,
      seq: before.seq,
      totalPence: before.totalPence,
      pdfKey: key,
      pdfReadyAt: after.pdfReadyAt,
      emailedAt: after.emailedAt,
    });
  });

  it("[P2-09] a VAT-registered invoice's PDF shows the VAT number, rate, net and VAT amounts", async () => {
    await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
    const a = await activated(owner, 1900);
    await renderInvoiceJob({ invoiceId: a.invoiceId }, owner);
    const stored = await privateStorage.get(`invoices/${a.shopId}/${a.invoiceId}.pdf`);
    const text = await pdfPageText(stored?.body ?? Buffer.alloc(0));
    for (const field of ["VAT no. GB123456789", "VAT at 20%", "£15.83", "£3.17", "£19.00"]) {
      expect(text).toContain(field);
    }
  });

  it("[P2-09] a producer that can't see the invoice (support, or not an admin) renders nothing", async () => {
    const a = await activated();
    expect(await renderInvoiceJob({ invoiceId: a.invoiceId }, support)).toEqual({
      invoiceId: a.invoiceId,
      skipped: "not-visible",
    });
    expect((await invoiceRow(a.invoiceId)).pdfKey).toBeNull();
    expect(await outboxFor("email", "invoice-issued", "invoiceId", a.invoiceId)).toHaveLength(0);
  });

  it("[P2-09] email:invoice-issued mails the billing email a link to the owner's download (sign-in first, M4)", async () => {
    const a = await activated();
    await renderInvoiceJob({ invoiceId: a.invoiceId }, finance);
    expect(await sendInvoiceIssued(a.invoiceId)).toBe("sent");
    const mail = await latestEmailTo(a.email, { subject: a.invoiceNumber });
    expect(mail.subject).toBe(`Moz Rewards invoice ${a.invoiceNumber}`);
    expect(mail.text).toContain("£29.99");
    expect(mail.text).toContain(`/api/shops/${a.shopId}/invoices/${a.invoiceId}`);
    expect(mail.text).toContain("signed in to your shop's owner account");
    expect(await sendInvoiceIssued("00000000-0000-4000-8000-000000000000")).toBe("skipped");
  });

  it("[P2-09] email:shop-activated mints a fresh invite token, audits the re-send and says the account is set up from the link", async () => {
    const a = await activated();
    const [invite] = await db().select().from(staffInvites).where(eq(staffInvites.id, a.inviteId));
    expect(await sendShopActivated(finance, a.inviteId)).toBe("sent");

    const mail = await latestEmailTo(a.email, { subject: "is approved" });
    expect(mail.text).toContain("Hi Ada,");
    expect(mail.text).toContain("Set up your owner account");
    expect(mail.text).toContain(a.shopCode);
    const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(mail.text)?.[1] ?? "";
    const [after] = await db().select().from(staffInvites).where(eq(staffInvites.id, a.inviteId));
    expect(after?.tokenHash).toBe(inviteTokenHash(token));
    expect(after?.tokenHash).not.toBe(invite?.tokenHash);
    expect(after?.sendCount).toBe((invite?.sendCount ?? 0) + 1);
    expect(await auditActions(a.inviteId)).toContain("shop.owner_invite_sent");
  });

  it("[P5-14] an owner invite at its 50 sends mails nothing, keeps its link and tells the developers", async () => {
    const a = await activated();
    const [before] = await db()
      .update(staffInvites)
      .set({ sendCount: 50 })
      .where(eq(staffInvites.id, a.inviteId))
      .returning();
    alerts.opsAlert.mockClear();
    expect(await sendShopActivated(finance, a.inviteId)).toBe("skipped");
    expect(await countEmailsTo(a.email)).toBe(0);
    const [after] = await db().select().from(staffInvites).where(eq(staffInvites.id, a.inviteId));
    expect(after?.tokenHash).toBe(before?.tokenHash);
    expect(after?.sendCount).toBe(50);
    expect(alerts.opsAlert).toHaveBeenCalledExactlyOnceWith("notifications.undelivered", {
      job: "shop-activated",
      inviteId: a.inviteId,
      shopId: a.shopId,
    });
  });

  it("[P2-09] finance re-sends only an owner invite it issued; support's re-send (M5) mails it, until an owner joins", async () => {
    const a = await activated(owner);
    const otherFinance = await admin("finance");
    expect(await sendShopActivated(otherFinance, a.inviteId)).toBe("skipped");
    expect(await countEmailsTo(a.email)).toBe(0);
    const [row] = await db().select().from(staffInvites).where(eq(staffInvites.id, a.inviteId));
    expect(row?.sendCount).toBe(1);
    // M5: the admin owner/support re-send from the application page; the job runs as that admin.
    expect(await sendShopActivated(support, a.inviteId)).toBe("sent");
    expect(await countEmailsTo(a.email)).toBe(1);
    // Once the shop has an active owner, nobody re-sends (RLS `staff_invites_admin_reissue`).
    const ownerUser = await makeUser();
    await makeStaff(a.shopId, ownerUser.id, "owner");
    expect(await sendShopActivated(support, a.inviteId)).toBe("skipped");
    expect(await sendShopActivated(owner, a.inviteId)).toBe("skipped");
    expect(await countEmailsTo(a.email)).toBe(1);
  });

  it("[P2-09] support's re-send mails the shop's real plan (C-136): lifetime says lifetime, monthly its renewal date", async () => {
    // Support can't read `plans` (RLS: owner/finance); the plan comes from the narrow definer, never a default.
    const life = await makeApplication();
    const lifetime = await activate(
      owner,
      activation(life.id, { plan: "lifetime", expiresOn: null }),
    );
    expect(await sendShopActivated(support, lifetime.inviteId)).toBe("sent");
    const lifeMail = await latestEmailTo(life.email);
    expect(lifeMail.text).toContain("Plan: Lifetime");
    expect(lifeMail.text).toContain("Never (lifetime)");
    expect(lifeMail.text).not.toContain("Monthly");

    const month = await activated(owner);
    expect(await sendShopActivated(support, month.inviteId)).toBe("sent");
    const monthMail = await latestEmailTo(month.email);
    expect(monthMail.text).toContain("Plan: Monthly");
    expect(monthMail.text).toMatch(/Renews: \d{1,2} [A-Z][a-z]{2} \d{4}/);
    expect(monthMail.text).not.toContain("Never (lifetime)");
  });

  it("[P2-09] the plan definer answers only an admin re-sender, for an open owner invite (C-136)", async () => {
    const a = await activated(owner);
    const planOf = (scope: AdminScope, inviteId: string) => readOwnerInvitePlan(scope, inviteId);
    expect(await planOf(support, a.inviteId)).toMatchObject({ plan: "monthly" });
    expect((await planOf(support, a.inviteId))?.expiresOn).toBeTruthy();
    // Not an owner invite's id → nothing.
    expect(await planOf(support, a.shopId)).toBeNull();
    // Closed invite → nothing.
    await db()
      .update(staffInvites)
      .set({ revokedAt: new Date(), revokedBy: owner.userId })
      .where(eq(staffInvites.id, a.inviteId));
    expect(await planOf(support, a.inviteId)).toBeNull();
    // Outside an admin owner/finance/support scope the definer refuses (42501): a shop owner, a customer.
    const b = await activated(owner);
    const call = (scope: Parameters<typeof withScope>[0]) =>
      withScope(scope, (q) =>
        q.execute(sql`SELECT * FROM public.owner_invite_plan(${b.inviteId}::uuid)`),
      ).then(
        (rows) => [...rows],
        (e: unknown) => {
          const err = e as { code?: string; cause?: { code?: string } };
          return err.cause?.code ?? err.code ?? "error";
        },
      );
    const staffUser = await makeUser();
    await makeStaff(b.shopId, staffUser.id, "owner");
    expect(
      await call(mintShopScope({ userId: staffUser.id, shopId: b.shopId, role: "owner" })),
    ).toBe("42501");
    expect(await call(mintCustomerScope({ userId: staffUser.id }))).toBe("42501");
    expect(await call(support)).toHaveLength(1);
  });

  it("[P2-09] an accepted or revoked owner invite sends no activation mail", async () => {
    const a = await activated();
    await db()
      .update(staffInvites)
      .set({ revokedAt: new Date(), revokedBy: owner.userId })
      .where(eq(staffInvites.id, a.inviteId));
    expect(await sendShopActivated(finance, a.inviteId)).toBe("skipped");
    expect(await countEmailsTo(a.email)).toBe(0);
  });

  it("[P2-09] email:application-rejected sends the admin's reason to the applicant, once rejected", async () => {
    const app = await makeApplication({ businessName: "Bean Counter" });
    expect(await sendApplicationRejected(support, app.id)).toBe("skipped"); // still pending
    const reason = "We couldn't confirm the business address you gave us.";
    await rejectApplication(support, { applicationId: app.id, reason, ip: IP });
    expect(await outboxFor("email", "application-rejected", "applicationId", app.id)).toEqual([
      { scopeKind: "admin", payload: { v: 1, data: { applicationId: app.id } } },
    ]);
    expect(await sendApplicationRejected(finance, app.id)).toBe("skipped"); // finance never rejects
    expect(await sendApplicationRejected(support, app.id)).toBe("sent");
    const mail = await latestEmailTo(app.email);
    expect(mail.subject).toBe("About your Moz Rewards application");
    expect(mail.text).toContain("Hi Ada,");
    expect(mail.text).toContain(reason);
  });

  describe("downloads", () => {
    const adminGet = async (p: Principal | null, id: string) =>
      runAsPrincipal(p, () =>
        adminInvoice(new Request(`http://localhost:3100/api/admin/invoices/${id}`), {
          params: Promise.resolve({ id }),
        }),
      );
    const shopGet = async (p: Principal | null, shopId: string, id: string) =>
      runAsPrincipal(p, () =>
        shopInvoice(new Request(`http://localhost:3100/api/shops/${shopId}/invoices/${id}`), {
          params: Promise.resolve({ shopId, id }),
        }),
      );

    it("[P2-09] admin: 409 while the PDF is prepared (one re-run request), then a 60 s presigned attachment, audited", async () => {
      const a = await activated();
      const p = await principal(finance.userId);

      const waiting = await adminGet(p, a.invoiceId);
      expect(waiting.status).toBe(409);
      expect(waiting.headers.get("Retry-After")).toBe("30");
      expect(waiting.headers.get("Cache-Control")).toBe("private, no-store");
      const rerun = await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId);
      expect(rerun.map((r) => r.scopeKind)).toEqual(["admin", "admin"]); // the activation's + the re-run
      expect((await adminGet(p, a.invoiceId)).status).toBe(409);
      expect(await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId)).toHaveLength(2);

      await renderInvoiceJob({ invoiceId: a.invoiceId }, finance);
      const res = await adminGet(p, a.invoiceId);
      expect(res.status).toBe(303);
      const location = res.headers.get("Location") ?? "";
      expect(location).toContain(`invoices/${a.shopId}/${a.invoiceId}.pdf`);
      expect(location).toContain("X-Amz-Expires=60");
      expect(decodeURIComponent(location)).toContain(
        `attachment; filename="invoice-${a.invoiceNumber}.pdf"`,
      );
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      const actions = await auditActions(a.invoiceId);
      expect(actions).toContain("invoice.download_not_ready");
      expect(actions).toContain("invoice.download");

      expect((await adminGet(p, "not-a-uuid")).status).toBe(404);
      expect((await adminGet(p, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
      expect((await adminGet(await principal(support.userId), a.invoiceId)).status).toBe(403);
    });

    it("[P2-09] shop owner: own shop's invoice only; staff and other shops' owners are refused", async () => {
      const a = await activated();
      await renderInvoiceJob({ invoiceId: a.invoiceId }, finance);
      const ownerUser = await makeUser();
      await makeStaff(a.shopId, ownerUser.id, "owner");
      const staffUser = await makeUser();
      await makeStaff(a.shopId, staffUser.id, "staff", { perAwardLimit: 100 });
      const other = await makeShop({ status: "active" });
      const otherOwner = await makeUser();
      await makeStaff(other.id, otherOwner.id, "owner");

      const ok = await shopGet(await principal(ownerUser.id), a.shopId, a.invoiceId);
      expect(ok.status).toBe(303);
      expect(ok.headers.get("Location")).toContain(`invoices/${a.shopId}/${a.invoiceId}.pdf`);
      expect(await auditActions(a.invoiceId)).toContain("invoice.download");

      expect((await shopGet(await principal(staffUser.id), a.shopId, a.invoiceId)).status).toBe(
        403,
      );
      expect((await shopGet(await principal(otherOwner.id), a.shopId, a.invoiceId)).status).toBe(
        403,
      );
      // Through its own shop's URL, another owner still can't reach this shop's invoice.
      expect((await shopGet(await principal(otherOwner.id), other.id, a.invoiceId)).status).toBe(
        404,
      );
      expect((await shopGet(null, a.shopId, a.invoiceId)).status).toBe(401);
    });

    /** Dead-letters the invoice's newest `pdf:invoice` row, as the worker's closeFailedOutboxRow does. */
    const failNewestInvoice = (invoiceId: string) =>
      db().execute(sql`
        UPDATE outbox SET failed_at = now()
        WHERE id = (SELECT id FROM outbox WHERE queue = 'pdf' AND job_name = 'invoice'
                      AND payload -> 'data' ->> 'invoiceId' = ${invoiceId}
                    ORDER BY created_at DESC, id DESC LIMIT 1)`);
    const json = { Accept: "application/json" };
    const adminFetch = async (p: Principal | null, id: string, query = "") =>
      runAsPrincipal(p, () =>
        adminInvoice(
          new Request(`http://localhost:3100/api/admin/invoices/${id}${query}`, { headers: json }),
          { params: Promise.resolve({ id }) },
        ),
      );

    it("[P2-09] JSON mode (fix-qa-1212 S2): a ready PDF answers { url } with no-store, one audit row, no redirect", async () => {
      const a = await activated();
      await renderInvoiceJob({ invoiceId: a.invoiceId }, finance);
      const before = (await auditActions(a.invoiceId)).filter((x) => x === "invoice.download");
      const res = await adminFetch(await principal(finance.userId), a.invoiceId);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      const body = (await res.json()) as { url: string };
      expect(Object.keys(body)).toEqual(["url"]);
      expect(body.url).toContain(`invoices/${a.shopId}/${a.invoiceId}.pdf`);
      expect(body.url).toContain("X-Amz-Expires=60");
      const after = (await auditActions(a.invoiceId)).filter((x) => x === "invoice.download");
      expect(after.length - before.length).toBe(1);
    });

    it("[P2-09] a PDF whose job failed for good (fix-qa-1212): FILE_FAILED, never 'being prepared'; the admin's Try again asks once", async () => {
      const a = await activated();
      const p = await principal(finance.userId);
      await failNewestInvoice(a.invoiceId);
      const failed = await adminFetch(p, a.invoiceId);
      expect(failed.status).toBe(409);
      expect(await failed.json()).toEqual({
        error: { code: "FILE_FAILED", message: "Couldn’t prepare the file." },
      });
      // A plain download of a failed file asks for nothing; only Try again does.
      expect(await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId)).toHaveLength(1);
      const retried = await adminFetch(p, a.invoiceId, "?retry=1");
      expect(retried.status).toBe(409);
      expect(((await retried.json()) as { error: { code: string } }).error.code).toBe("NOT_READY");
      expect(await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId)).toHaveLength(2);
      // The new job isn't failed: a second Try again is a plain "being prepared" and asks for nothing more.
      const again = await adminFetch(p, a.invoiceId, "?retry=1");
      expect(((await again.json()) as { error: { code: string } }).error.code).toBe("NOT_READY");
      expect(await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId)).toHaveLength(2);
    });

    it("[P2-09] the shop owner sees a failed PDF as failed (team told) and can't ask again (fix-qa-1212 S2)", async () => {
      const a = await activated();
      await failNewestInvoice(a.invoiceId);
      const ownerUser = await makeUser();
      await makeStaff(a.shopId, ownerUser.id, "owner");
      const p = await principal(ownerUser.id);
      const res = await runAsPrincipal(p, () =>
        shopInvoice(
          new Request(
            `http://localhost:3100/api/shops/${a.shopId}/invoices/${a.invoiceId}?retry=1`,
            { headers: json },
          ),
          { params: Promise.resolve({ shopId: a.shopId, id: a.invoiceId }) },
        ),
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: {
          code: "FILE_FAILED",
          message: "Couldn’t prepare the file. Our team has been told.",
        },
      });
      expect(await outboxFor("pdf", "invoice", "invoiceId", a.invoiceId)).toHaveLength(1);
    });
  });
});
