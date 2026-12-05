import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, outbox } from "@/server/db/schema";
import { downloadInvoicePdf } from "@/server/services/invoice-download";
import { activate, activation, admin, makeApplication, setSettings } from "../support/billing";
import { ensureBucket } from "../support/storage";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

beforeAll(async () => {
  await ensureBucket();
  await setSettings();
});

/**
 * P2-16 (P2-B close code review L8): the invoice download checks storage and takes the regeneration slot in Redis
 * outside any transaction, then writes the audit row and the regeneration request together. The behaviour is
 * unchanged: a missing PDF is 409 "being prepared", audited, and asks for one regeneration per slot.
 */
describe("[P2-16] invoice download", () => {
  it("[P2-16] an admin's download of a missing PDF: 409, audited each time, one regeneration request per slot", async () => {
    const finance = await admin("finance");
    const app = await makeApplication();
    const { invoiceId } = await activate(finance, activation(app.id));
    const regenRequests = async () =>
      (
        await db()
          .select({ id: outbox.id })
          .from(outbox)
          .where(and(eq(outbox.queue, "pdf"), eq(outbox.jobName, "invoice")))
      ).length;
    const before = await regenRequests(); // the activation's own PDF job among them (the payload is sealed)
    const principal = await loadPrincipal({
      userId: finance.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const get = () =>
      downloadInvoicePdf(
        new Request(`http://localhost:3100/api/admin/invoices/${invoiceId}/pdf`),
        { kind: "admin" },
        invoiceId,
      );
    await runAsPrincipal(principal, async () => {
      expect((await get()).status).toBe(409);
      expect((await get()).status).toBe(409);
    });
    expect(await regenRequests()).toBe(before + 1);
    const audits = await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, invoiceId), eq(auditLogs.actorId, finance.userId)));
    expect(audits.filter((a) => a.action === "invoice.download_not_ready")).toHaveLength(2);
  });
});
