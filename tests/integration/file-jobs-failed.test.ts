import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type Scope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { failedJobs, outbox } from "@/server/db/schema";
import { type FileJob, readFailedFileRefs } from "@/server/repos/file-jobs";
import { makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";

/**
 * fix-qa-1212 group 1 (plan "Security design check" M1–M4, S3–S5): `file_jobs_failed` answers which refs' newest
 * outbox row is dead-lettered, for allowlisted file jobs only, under per-job scope and role checks; a kit is always
 * the caller's own shop. Tagged with the tasks that own the screens: P2-06 kit, P1-12 receipts.
 */
const MIN = 60_000;

async function row(o: {
  queue?: string;
  job: string;
  data: Record<string, unknown>;
  shopId?: string | null;
  at: Date;
  failed: boolean;
}): Promise<string> {
  const id = newId();
  await db()
    .insert(outbox)
    .values({
      id,
      queue: o.queue ?? "pdf",
      jobName: o.job,
      payload: { v: 1, data: o.data },
      createdAt: o.at,
      dispatchedAt: o.at,
      failedAt: o.failed ? o.at : null,
      scopeKind: o.shopId ? "shop" : "system",
      scopeShopId: o.shopId ?? null,
    });
  return id;
}

async function shopScope(role: "owner" | "staff") {
  const user = await makeUser();
  const shop = await makeShop();
  await makeStaff(shop.id, user.id, role);
  return { shop, scope: mintShopScope({ userId: user.id, shopId: shop.id, role }) };
}

const failed = (scope: Scope, job: FileJob, refs: string[]) => readFailedFileRefs(scope, job, refs);

describe("[P2-06] file_jobs_failed: the kit (fix-qa-1212)", () => {
  it("a kit file is failed when its newest row for the caller's own shop failed; another shop's failure never shows", async () => {
    const mine = await shopScope("owner");
    const other = await shopScope("staff");
    const t = Date.now();
    await row({
      job: "kit",
      data: { kind: "poster" },
      shopId: mine.shop.id,
      at: new Date(t - 5 * MIN),
      failed: true,
    });
    await row({
      job: "kit",
      data: { kind: "table-tent" },
      shopId: other.shop.id,
      at: new Date(t - MIN),
      failed: true,
    });
    expect(await failed(mine.scope, "pdf/kit", ["poster", "table-tent"])).toEqual(
      new Set(["poster"]),
    );
    expect(await failed(other.scope, "pdf/kit", ["poster", "table-tent"])).toEqual(
      new Set(["table-tent"]),
    );
  });

  it("a newer try that hasn't failed clears it (newest row wins, ties broken by id)", async () => {
    const mine = await shopScope("staff");
    const t = Date.now();
    await row({
      job: "kit",
      data: { kind: "poster" },
      shopId: mine.shop.id,
      at: new Date(t - 9 * MIN),
      failed: true,
    });
    await row({
      job: "kit",
      data: { kind: "poster" },
      shopId: mine.shop.id,
      at: new Date(t - MIN),
      failed: false,
    });
    expect(await failed(mine.scope, "pdf/kit", ["poster"])).toEqual(new Set());
  });

  it("a deactivated team member gets nothing (live staff check)", async () => {
    const user = await makeUser();
    const shop = await makeShop();
    await makeStaff(shop.id, user.id, "staff", { active: false });
    await row({
      job: "kit",
      data: { kind: "poster" },
      shopId: shop.id,
      at: new Date(),
      failed: true,
    });
    const scope = mintShopScope({ userId: user.id, shopId: shop.id, role: "staff" });
    expect(await failed(scope, "pdf/kit", ["poster"])).toEqual(new Set());
  });
});

describe("[P1-12] file_jobs_failed: refs, roles and limits (fix-qa-1212)", () => {
  it("receipts: a customer or the shop team gets the failed refs only; a pruned (missing) ref is not failed", async () => {
    const a = newId();
    const b = newId();
    const pruned = newId();
    const at = new Date();
    await row({ job: "receipt", data: { receiptId: a }, at, failed: true });
    await row({ job: "receipt", data: { receiptId: b }, at, failed: false });
    const customer = mintCustomerScope({ userId: (await makeUser()).id });
    expect(await failed(customer, "pdf/receipt", [a, b, pruned])).toEqual(new Set([a]));
    const team = await shopScope("staff");
    expect(await failed(team.scope, "pdf/receipt", [a])).toEqual(new Set([a]));
  });

  it("invoices and credit notes: admin owner or finance, or the shop owner; never staff or support", async () => {
    const inv = newId();
    const cn = newId();
    const at = new Date();
    await row({ job: "invoice", data: { invoiceId: inv }, at, failed: true });
    await row({ job: "credit-note", data: { creditNoteId: cn }, at, failed: true });
    const adminOf = async (role: "owner" | "finance" | "support") => {
      const u = await makeUser();
      await makeAdmin(u.id, role);
      return mintAdminScope({ userId: u.id, role });
    };
    expect(await failed(await adminOf("finance"), "pdf/invoice", [inv])).toEqual(new Set([inv]));
    expect(await failed(await adminOf("owner"), "pdf/credit-note", [cn])).toEqual(new Set([cn]));
    expect(await failed(await adminOf("support"), "pdf/invoice", [inv])).toEqual(new Set());
    expect(await failed((await shopScope("owner")).scope, "pdf/invoice", [inv])).toEqual(
      new Set([inv]),
    );
    expect(await failed((await shopScope("staff")).scope, "pdf/invoice", [inv])).toEqual(new Set());
  });

  it("tag batches: admin owner or support only", async () => {
    const batch = newId();
    await row({ job: "tag-batch", data: { batchId: batch }, at: new Date(), failed: true });
    const u = await makeUser();
    await makeAdmin(u.id, "support");
    expect(
      await failed(mintAdminScope({ userId: u.id, role: "support" }), "pdf/tag-batch", [batch]),
    ).toEqual(new Set([batch]));
    expect(await failed((await shopScope("owner")).scope, "pdf/tag-batch", [batch])).toEqual(
      new Set(),
    );
  });

  it("S1: a dead letter an admin owner is retrying isn't failed; failed again, it is", async () => {
    const r = newId();
    const outboxId = await row({
      job: "receipt",
      data: { receiptId: r },
      at: new Date(),
      failed: true,
    });
    const [dl] = await db()
      .insert(failedJobs)
      .values({
        queue: "pdf",
        jobName: "receipt",
        jobId: outboxId,
        payload: {},
        error: "Error: storage down",
        attempts: 3,
        status: "retrying",
        retryingSince: new Date(),
      })
      .returning({ id: failedJobs.id });
    const customer = mintCustomerScope({ userId: (await makeUser()).id });
    expect(await failed(customer, "pdf/receipt", [r])).toEqual(new Set());
    await db()
      .update(failedJobs)
      .set({ status: "failed", retryingSince: null })
      .where(sql`${failedJobs.id} = ${dl?.id ?? ""}`);
    expect(await failed(customer, "pdf/receipt", [r])).toEqual(new Set([r]));
  });

  it("[IC-5] a failed job of a bill not in pounds is found under its own name only", async () => {
    const [inv, cn] = [newId(), newId()];
    const at = new Date();
    await row({ job: "invoice-intl", data: { invoiceId: inv }, at, failed: true });
    await row({ job: "credit-note-intl", data: { creditNoteId: cn }, at, failed: true });
    const u = await makeUser();
    await makeAdmin(u.id, "finance");
    const finance = mintAdminScope({ userId: u.id, role: "finance" });
    expect(await failed(finance, "pdf/invoice-intl", [inv, cn])).toEqual(new Set([inv]));
    expect(await failed(finance, "pdf/credit-note-intl", [inv, cn])).toEqual(new Set([cn]));
    expect(await failed(finance, "pdf/invoice", [inv])).toEqual(new Set());
  });

  it("a ref of another job never matches (queue and job name both checked)", async () => {
    const id = newId();
    await row({ job: "credit-note", data: { creditNoteId: id }, at: new Date(), failed: true });
    await row({
      queue: "images",
      job: "process",
      data: { uploadId: id },
      at: new Date(),
      failed: true,
    });
    const u = await makeUser();
    await makeAdmin(u.id, "owner");
    const owner = mintAdminScope({ userId: u.id, role: "owner" });
    expect(await failed(owner, "pdf/invoice", [id])).toEqual(new Set());
    expect(await failed((await shopScope("owner")).scope, "images/offer-banner", [id])).toEqual(
      new Set(),
    );
  });

  it("a public scope gets nothing; an unknown job and more than 20 refs are refused", async () => {
    const id = newId();
    await row({ job: "receipt", data: { receiptId: id }, at: new Date(), failed: true });
    expect(await failed(publicScope("fix-qa-1212 test"), "pdf/receipt", [id])).toEqual(new Set());
    const customer = mintCustomerScope({ userId: (await makeUser()).id });
    await expect(failed(customer, "exports/customer-erase" as FileJob, [id])).rejects.toMatchObject(
      {
        cause: { message: expect.stringMatching(/unknown job/) as unknown },
      },
    );
    const many = Array.from({ length: 21 }, () => newId());
    await expect(failed(customer, "pdf/receipt", many)).rejects.toThrow(/at most 20/);
    await expect(failed(customer, "pdf/receipt", ["{a,b}"])).rejects.toThrow(/malformed/);
  });

  it("only moz_app may call it; the owner role is NOLOGIN and can't bypass RLS", async () => {
    const [grant] = await db().execute<{ app: boolean; worker: boolean; auth: boolean }>(sql`
      SELECT has_function_privilege('moz_app', 'public.file_jobs_failed(text, text[])', 'EXECUTE') AS app,
             has_function_privilege('moz_worker', 'public.file_jobs_failed(text, text[])', 'EXECUTE') AS worker,
             has_function_privilege('moz_auth', 'public.file_jobs_failed(text, text[])', 'EXECUTE') AS auth`);
    expect(grant).toEqual({ app: true, worker: false, auth: false });
    const [role] = await db().execute<{ rolcanlogin: boolean; rolbypassrls: boolean }>(
      sql`SELECT rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = 'moz_file_state'`,
    );
    expect(role).toEqual({ rolcanlogin: false, rolbypassrls: false });
  });

  it("the newest-row read is an index scan on outbox_file_ref_idx", async () => {
    const plan = await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": string }>(sql`
        EXPLAIN SELECT o.failed_at FROM outbox o
        WHERE o.queue = 'pdf' AND o.job_name = 'receipt'
          AND public.outbox_file_ref(o.queue, o.job_name, o.payload, o.scope_shop_id) = 'x'
        ORDER BY o.created_at DESC NULLS LAST, o.id DESC NULLS LAST LIMIT 1`);
      return [...rows].map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("outbox_file_ref_idx");
    expect(plan).not.toMatch(/Sort/);
  });
});
