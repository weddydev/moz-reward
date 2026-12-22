import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AuditAction } from "@/lib/audit-catalog";
import type * as AuditLogModule from "@/lib/audit-log";
import { parseAuditFilters } from "@/lib/audit-log";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { auditLogs, users } from "@/server/db/schema";
import { env } from "@/server/env";
import { AppError, isAppError } from "@/server/errors";
import { adminRead, transaction, withScope } from "@/server/repos/_base";
import { listAdminCustomerAudit } from "@/server/repos/admin-customers";
import { readAuditActorNames } from "@/server/repos/audit-log";
import { audit } from "@/server/services/audit";
import {
  assertExportOrigin,
  auditExportRoute,
  refusalFor,
} from "@/server/services/audit-export-route";
import {
  AUDIT_LOG_MESSAGES,
  auditFiltersHash,
  exportAuditCsv,
  readAuditLogPage,
} from "@/server/services/audit-log";
import { makeAdmin, makeShop, makeUser } from "../fixtures/factories";
import { chunkedBody } from "../support/chunked-body";

/**
 * P2-15 step C (plan docs/phases/P2-15-plan.md §3, §11; design check MEDIUM 1, MEDIUM 2, LOW 5): the read wall (full
 * rows for the admin owner only; support's customer history through the meta-free definer), the viewer's keyset and
 * filters, the actor names definer's 50-id cap, the read-time scrub, and the CSV export (step-up bound to the
 * filters, 92 days, the row cap, formula-safe cells, free-text placeholder, one snapshot, 5 an hour, audited,
 * same-origin only).
 */

// A small row cap so the "over the cap" case needs a handful of rows, not 100,000.
vi.mock("@/lib/audit-log", async (importOriginal) => {
  const actual = await importOriginal<typeof AuditLogModule>();
  return { ...actual, AUDIT_EXPORT_MAX_ROWS: 5 };
});

const HOUR = 60 * 60 * 1000;

async function admin(role: AdminRole, name = "Ada Admin"): Promise<AdminScope> {
  const user = await makeUser({ name });
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** Rows straight into the log (as the table owner), each with its own `at`. */
async function seed(
  rows: {
    action?: string;
    actorId?: string | null;
    actorRole?: string;
    entity?: string;
    entityId: string;
    meta?: Record<string, unknown>;
    at: Date;
  }[],
): Promise<string[]> {
  const ids = rows.map(() => newId());
  await db()
    .insert(auditLogs)
    .values(
      rows.map((r, i) => ({
        id: ids[i] ?? newId(),
        actorId: r.actorId ?? null,
        actorRole: r.actorRole ?? "system",
        action: r.action ?? "shop.archive",
        entity: r.entity ?? "shop",
        entityId: r.entityId,
        meta: r.meta ?? {},
        at: r.at,
      })),
    );
  return ids;
}

async function failure(
  run: () => Promise<unknown>,
): Promise<{ code?: string; message?: string | undefined }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    const e = pgError(err);
    return { code: e.code ?? "THROWN", message: e.constraint };
  }
  return {};
}

const marker = (): string => `t${newId().replace(/-/g, "").slice(-20)}`;

describe("[P2-15] audit read wall (design check MEDIUM 1)", () => {
  it("support, moderator and finance read 0 audit rows through the web role; the owner reads them", async () => {
    const id = marker();
    await seed([{ entityId: id, at: new Date(Date.now() - HOUR), meta: { secret: "meta" } }]);
    const read = (scope: AdminScope) =>
      withScope(scope, (q) => q.select().from(auditLogs).where(eq(auditLogs.entityId, id)));
    for (const role of ["support", "moderator", "finance"] as const) {
      expect(await read(await admin(role)), role).toEqual([]);
    }
    expect(await read(await admin("owner"))).toHaveLength(1);
    // Nor a shop owner (no admin role at all).
    const shop = await makeShop();
    const shopOwner = mintShopScope({
      userId: (await makeUser()).id,
      shopId: shop.id,
      role: "owner",
    });
    expect(await read(shopOwner as unknown as AdminScope)).toEqual([]);
  });

  it("support still sees a customer's history through admin_customer_audit, without meta; moderator is refused", async () => {
    const customer = await makeUser();
    await seed([
      {
        action: "customer.block",
        actorRole: "admin:owner",
        entity: "user",
        entityId: customer.id,
        meta: { reasonLength: 12 },
        at: new Date(Date.now() - HOUR),
      },
    ]);
    const support = await admin("support");
    const history = await adminRead(support, { entity: "user", reason: "test" }, (tx) =>
      listAdminCustomerAudit(support, tx, customer.id),
    );
    expect(history).toEqual([
      { action: "customer.block", actorRole: "admin:owner", at: expect.any(Date) as unknown },
    ]);
    const moderator = await admin("moderator");
    expect(
      await failure(() =>
        transaction(moderator, (tx) => listAdminCustomerAudit(moderator, tx, customer.id)),
      ),
    ).toMatchObject({ code: "42501" });
    // The definer's role holds no meta column and is NOLOGIN, no BYPASSRLS.
    const [cat] = await db().execute<{ meta: boolean; login: boolean; bypass: boolean }>(sql`
      SELECT has_column_privilege('moz_audit_customer', 'audit_logs', 'meta', 'SELECT') AS meta,
             r.rolcanlogin AS login, r.rolbypassrls AS bypass
        FROM pg_roles r WHERE r.rolname = 'moz_audit_customer'`);
    expect(cat).toEqual({ meta: false, login: false, bypass: false });
  });

  it("audit_actor_names: owner only, at most 50 ids (51 refused by the database)", async () => {
    const owner = await admin("owner");
    const erased = await makeUser({ name: "Gone Person" });
    await db().execute(sql`UPDATE users SET erased_at = now() WHERE id = ${erased.id}`);
    const fifty = [owner.userId, erased.id, ...Array.from({ length: 48 }, () => newId())];
    const names = await transaction(owner, (tx) => readAuditActorNames(owner, tx, fifty));
    expect(names).toEqual(
      expect.arrayContaining([
        { userId: owner.userId, name: "Ada Admin", erased: false },
        { userId: erased.id, name: null, erased: true },
      ]),
    );
    const call = (scope: AdminScope, ids: string[]) =>
      failure(() =>
        transaction(scope, (tx) =>
          withScope(
            scope,
            (q) =>
              q.execute(
                sql`SELECT * FROM public.audit_actor_names(${`{${ids.join(",")}}`}::uuid[])`,
              ),
            tx,
          ),
        ),
      );
    expect(await call(owner, [...fifty, newId()])).toMatchObject({ code: "54000" });
    expect(await call(await admin("support"), [owner.userId])).toMatchObject({ code: "42501" });
    await expect(
      transaction(owner, (tx) => readAuditActorNames(owner, tx, [...fifty, newId()])),
    ).rejects.toThrow(/at most 50/);
  });
});

describe("[P2-15] audit log viewer", () => {
  it("pages 50 at a time by (at, id) with no duplicate or missing row, rows sharing one `at` included", async () => {
    const owner = await admin("owner");
    const id = marker();
    const same = new Date(Date.now() - 2 * HOUR);
    const rows = [
      ...Array.from({ length: 110 }, () => ({ entityId: id, at: same })),
      ...Array.from({ length: 13 }, (_, i) => ({
        entityId: id,
        at: new Date(same.getTime() - (i + 1) * 1000),
      })),
    ];
    const ids = await seed(rows);
    // Two more inside the same millisecond, apart only by microseconds.
    const micro = [newId(), newId()];
    await db().execute(sql`
      INSERT INTO audit_logs (id, actor_role, action, entity, entity_id, meta, at) VALUES
        (${micro[0]}, 'system', 'shop.archive', 'shop', ${id}, '{}',
         date_trunc('milliseconds', now() - interval '3 hours') + interval '1 microsecond'),
        (${micro[1]}, 'system', 'shop.archive', 'shop', ${id}, '{}',
         date_trunc('milliseconds', now() - interval '3 hours') + interval '2 microseconds')`);
    const params = { entityId: id };
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await readAuditLogPage(owner, { ...params, ...(cursor ? { cursor } : {}) });
      expect(page.rows.length).toBeLessThanOrEqual(50);
      seen.push(...page.rows.map((r) => r.id));
      for (let i = 1; i < page.rows.length; i++) {
        const a = page.rows[i - 1];
        const b = page.rows[i];
        if (a && b) expect(a.at.getTime()).toBeGreaterThanOrEqual(b.at.getTime());
      }
      cursor = page.next ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...ids, ...micro].sort());
    expect(seen.indexOf(micro[1] ?? "")).toBe(seen.indexOf(micro[0] ?? "") - 1);
  });

  it("filters by actor (user or System), action, entity, entity id and dates; a tampered cursor gives the first page", async () => {
    const owner = await admin("owner");
    const actor = await admin("support", "Sam Support");
    const id = marker();
    const now = Date.now();
    await seed([
      {
        entityId: id,
        at: new Date(now - HOUR),
        actorId: actor.userId,
        actorRole: "admin:support",
        action: "shop.suspend",
      },
      { entityId: id, at: new Date(now - 2 * HOUR), action: "shop.archive" },
      { entityId: id, at: new Date(now - 2 * HOUR), entity: "user", action: "customer.block" },
      { entityId: id, at: new Date(now + 2 * 24 * HOUR), action: "shop.archive" },
    ]);
    const actions = async (params: Record<string, string>) =>
      (await readAuditLogPage(owner, { entityId: id, ...params })).rows.map((r) => r.action);
    expect((await actions({})).sort()).toEqual(["customer.block", "shop.archive", "shop.suspend"]);
    expect(await actions({ actor: actor.userId })).toEqual(["shop.suspend"]);
    expect(await actions({ actorId: actor.userId, actor: "system" })).toEqual(["shop.suspend"]);
    expect((await actions({ actor: "system" })).sort()).toEqual(["customer.block", "shop.archive"]);
    expect(await actions({ action: "customer.block" })).toEqual(["customer.block"]);
    expect(await actions({ entity: "user" })).toEqual(["customer.block"]);
    // Partitions exist from this month on: the row outside the default range is 2 days ahead.
    const later = new Date(now + 3 * 24 * HOUR).toISOString().slice(0, 10);
    expect(await actions({ to: later, action: "shop.archive" })).toEqual([
      "shop.archive",
      "shop.archive",
    ]);
    expect(await actions({ cursor: "tampered" })).toHaveLength(3);
    const page = await readAuditLogPage(owner, { entityId: id, actor: actor.userId });
    expect(page.rows[0]).toMatchObject({
      actorName: "Sam Support",
      actorRole: "admin:support",
      label: "Shop suspended",
    });
    const sys = await readAuditLogPage(owner, { entityId: id, action: "shop.archive" });
    expect(sys.rows[0]?.actorName).toBe("System");
    expect(await actions({ entityId: marker() })).toEqual([]);
  });

  it("masks a name and member ID typed into a suspension reason; the read itself is one admin.read without values", async () => {
    const owner = await admin("owner", "Olive Owner");
    const shop = await makeShop();
    await audit(db(), {
      actor: owner,
      action: "shop.suspend",
      entity: "shop",
      entityId: shop.id,
      meta: {
        from: "active",
        to: "suspended",
        reason: "Aisha Khan (K7Q-42M) at SW1A 1AA, per Olive Owner",
      },
    });
    const page = await readAuditLogPage(owner, { entityId: shop.id, action: "shop.suspend" });
    expect(page.rows[0]?.meta).toEqual({
      from: "active",
      to: "suspended",
      reason: "[name] ([member id]) at [postcode], per [name]",
    });
    const reads = await db()
      .select({ meta: auditLogs.meta, entity: auditLogs.entity })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "admin.read"), eq(auditLogs.actorId, owner.userId)));
    expect(reads).toEqual([
      {
        entity: "audit_logs",
        meta: { reason: "audit_log", filters: ["action", "entityId"], paged: false },
      },
    ]);
    expect(JSON.stringify(reads)).not.toContain(shop.id);
  });

  it("names an erased actor 'Former member' and an actor id with no account 'Unknown account'", async () => {
    const owner = await admin("owner");
    const gone = await admin("support", "Gina Gone");
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, gone.userId));
    const id = marker();
    const now = Date.now();
    await seed([
      { entityId: id, at: new Date(now - HOUR), actorId: gone.userId, actorRole: "admin:support" },
      { entityId: id, at: new Date(now - 2 * HOUR), actorId: newId(), actorRole: "admin:support" },
    ]);
    const page = await readAuditLogPage(owner, { entityId: id });
    expect(page.rows.map((r) => r.actorName)).toEqual(["Former member", "Unknown account"]);
    expect(JSON.stringify(page.rows)).not.toContain("Gina Gone");
  });

  it("refuses the viewer to every admin role but the owner", async () => {
    for (const role of ["support", "moderator", "finance"] as const) {
      expect(
        await failure(() => readAuditLogPage(mintAdminScope({ userId: newId(), role }), {})),
      ).toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });
});

describe("[P2-15] audit CSV export (design check MEDIUM 2, LOW 5)", () => {
  const sessionId = newId();
  const now = new Date();

  async function grant(owner: AdminScope, params: Record<string, string>): Promise<void> {
    await storeStepUpGrant({
      sessionId,
      userId: owner.userId,
      filtersHash: auditFiltersHash(parseAuditFilters(params, now).filters),
      purpose: "audit-export",
    });
  }

  it("needs a step-up bound to exactly these filters; refuses over 92 days before using a grant", async () => {
    const owner = await admin("owner");
    const id = marker();
    await seed([{ entityId: id, at: new Date(Date.now() - HOUR) }]);
    const params = { entityId: id };
    expect(
      await failure(() => exportAuditCsv(owner, { params, sessionId, ip: "203.0.113.9" })),
    ).toMatchObject({
      code: "MFA_REQUIRED",
    });
    await grant(owner, { entityId: marker() });
    expect(
      await failure(() => exportAuditCsv(owner, { params, sessionId, ip: "203.0.113.9" })),
    ).toMatchObject({
      code: "MFA_REQUIRED",
    });
    const wide = { entityId: id, from: "2026-01-01", to: "2026-12-01" };
    await grant(owner, wide);
    expect(
      await failure(() => exportAuditCsv(owner, { params: wide, sessionId, ip: "203.0.113.9" })),
    ).toEqual({
      code: "VALIDATION",
      message: AUDIT_LOG_MESSAGES.tooLong,
    });
    expect(
      await failure(() => exportAuditCsv(owner, { params, sessionId: undefined, ip: "x" })),
    ).toMatchObject({
      code: "REAUTH_REQUIRED",
    });
    expect(
      await failure(() =>
        exportAuditCsv(mintAdminScope({ userId: owner.userId, role: "support" }), {
          params,
          sessionId,
          ip: "x",
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });

  it("streams a formula-safe CSV with free text replaced, counted and streamed in one snapshot, and audits it", async () => {
    const owner = await admin("owner");
    const id = marker();
    await seed([
      {
        entityId: id,
        at: new Date(Date.now() - HOUR),
        action: "shop.suspend",
        actorRole: '=HYPERLINK("http://x")',
        meta: { from: "active", reason: "Aisha Khan K7Q-42M" },
      },
      { entityId: id, at: new Date(Date.now() - 2 * HOUR), meta: { note: "+44 20" } },
    ]);
    const params = { entityId: id };
    await grant(owner, params);
    const file = await exportAuditCsv(owner, { params, sessionId, ip: "203.0.113.9", now });
    expect(file.rows).toBe(2);
    // A row committed after the count is not in the file (one REPEATABLE READ snapshot).
    await seed([{ entityId: id, at: new Date(Date.now() - 30 * 60 * 1000) }]);
    const csv = await new Response(file.body).text();
    const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("at,actor_id,actor_role,action,entity,entity_id,meta");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`'=HYPERLINK(""http://x"")`);
    expect(lines[1]).toContain("[free text, 18 chars]");
    expect(csv).not.toContain("Aisha");
    expect(csv).not.toContain("K7Q");
    expect(file.fileName).toMatch(
      /^moz-rewards-audit-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const [row] = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "audit.export" as AuditAction),
          eq(auditLogs.actorId, owner.userId),
        ),
      );
    expect(row?.meta).toMatchObject({ rows: 2, filters: ["entityId"], days: 7 });
    expect(JSON.stringify(row?.meta)).not.toContain(id);
  });

  it("refuses over the row cap before any byte, and writes no export row", async () => {
    const owner = await admin("owner");
    const id = marker();
    await seed(
      Array.from({ length: 6 }, (_, i) => ({
        entityId: id,
        at: new Date(Date.now() - (i + 1) * 60_000),
      })),
    );
    const params = { entityId: id };
    await grant(owner, params);
    expect(await failure(() => exportAuditCsv(owner, { params, sessionId, ip: "x", now }))).toEqual(
      {
        code: "VALIDATION",
        message: AUDIT_LOG_MESSAGES.tooMany,
      },
    );
    const rows = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "audit.export" as AuditAction),
          eq(auditLogs.actorId, owner.userId),
        ),
      );
    expect(rows).toEqual([]);
  });

  it("allows 5 exports an hour per owner", async () => {
    const owner = await admin("owner");
    const params = { entityId: marker() };
    for (let i = 0; i < 5; i++) {
      await grant(owner, params);
      const file = await exportAuditCsv(owner, { params, sessionId, ip: "x", now });
      await new Response(file.body).text();
    }
    await grant(owner, params);
    expect(
      await failure(() => exportAuditCsv(owner, { params, sessionId, ip: "x", now })),
    ).toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("turns each refusal into the page's reason (limited, unavailable, step-up, rows, range, denied)", () => {
    const reason = (code: ConstructorParameters<typeof AppError>[0], message?: string) =>
      refusalFor(new AppError(code, message));
    expect(reason("RATE_LIMITED")).toBe("limited");
    expect(reason("UNAVAILABLE")).toBe("unavailable");
    expect(reason("MFA_REQUIRED")).toBe("stepup");
    expect(reason("REAUTH_REQUIRED")).toBe("stepup");
    expect(reason("VALIDATION", AUDIT_LOG_MESSAGES.tooMany)).toBe("rows");
    expect(reason("VALIDATION", AUDIT_LOG_MESSAGES.tooLong)).toBe("range");
    expect(reason("FORBIDDEN")).toBe("denied");
    expect(reason("PAYLOAD_TOO_LARGE")).toBe("denied");
  });

  it("[P5-14] the route reads a form sent in chunks only up to its cap, then goes back to the page (C-231)", async () => {
    const owner = await admin("owner");
    const principal = await loadPrincipal({
      userId: owner.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const appOrigin = new URL(env().APP_URL).origin;
    const chunked = chunkedBody(100_000, { prefix: "action=shop.close&x=" });
    const res = await runAsPrincipal(principal, () =>
      auditExportRoute(
        new Request(`${appOrigin}/api/admin/audit/export`, {
          method: "POST",
          headers: { origin: appOrigin, "content-type": "application/x-www-form-urlencoded" },
          ...chunked.init,
        }),
      ),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toMatch(/export=denied$/);
    expect(chunked.sent()).toBeGreaterThan(0);
    expect(chunked.sent()).toBeLessThanOrEqual(3 * 1024);
  });

  it("is a same-origin POST only: a foreign or missing Origin, or Sec-Fetch-Site cross-site / same-site, is refused", () => {
    const appOrigin = new URL(env().APP_URL).origin;
    const req = (headers: Record<string, string>) =>
      new Request(`${appOrigin}/api/admin/audit/export`, { method: "POST", headers });
    expect(() => {
      assertExportOrigin(req({ origin: appOrigin, "sec-fetch-site": "same-origin" }));
    }).not.toThrow();
    expect(() => {
      assertExportOrigin(req({ origin: appOrigin }));
    }).not.toThrow();
    for (const headers of [
      { origin: "https://evil.example" },
      { origin: appOrigin, "sec-fetch-site": "cross-site" },
      { origin: appOrigin, "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "same-origin" },
      {},
    ]) {
      expect(() => {
        assertExportOrigin(req(headers));
      }, JSON.stringify(headers)).toThrow(/blocked/);
    }
  });
});
