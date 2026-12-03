import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { generateShopCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import type { AdminRole } from "@/server/authz/policies";
import { mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { type Executor, withScope } from "@/server/repos/_base";
import { makeAdmin, makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * P2-09 migration 0053 walls, straight against the database roles (design: docs/phases/P2-09-design.md as amended
 * by DECISIONS 2 Dec "P2-09 design"): H1 activation-bound inserts, M1 decide-once, M2 append-only money records,
 * the gap-free counter, invoice immutability, H2 invoice settings, M5 owner-invite re-issue.
 */

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "error";
  }
  return undefined;
}

const rows = <T>(r: unknown): T[] => (r as { rows?: T[] }).rows ?? (r as T[]);

async function admin(role: AdminRole): Promise<{ userId: string; role: AdminRole }> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return { userId: user.id, role };
}

function as<T>(who: { userId: string; role: AdminRole }, fn: (q: Executor) => Promise<T>) {
  return withScope(mintAdminScope(who), fn);
}

async function makeApplication(): Promise<string> {
  const id = newId();
  const email = `applicant-${id.slice(-8)}@example.com`;
  await db().execute(sql`
    INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at)
    VALUES (${id}, ${email}, 'Corner Café', 'monthly', '{"businessName":"Corner Café"}'::jsonb, ${newId()}, now())`);
  return id;
}

const today = sql`(now() AT TIME ZONE 'Europe/London')::date`;

/** Step 1 of an activation: approve and name the new shop (one statement, as the service does). */
const approve = (q: Executor, appId: string, shopId: string, by: string) =>
  q.execute(sql`UPDATE applications SET status = 'approved', shop_id = ${shopId}, reviewed_by = ${by},
                  reviewed_at = now() WHERE id = ${appId} AND status = 'pending' RETURNING id`);

const insertShop = (q: Executor, shopId: string) =>
  q.execute(sql`INSERT INTO shops (id, slug, shop_code, name, category, status)
                VALUES (${shopId}, ${`s-${shopId.slice(-12)}`}, ${generateShopCode()},
                        'Corner Café', 'cafe', 'active')`);

async function issueInvoice(q: Executor, shopId: string, recordedBy: string) {
  const paymentId = newId();
  await q.execute(sql`INSERT INTO payments (id, shop_id, kind, amount_pence, method, paid_on, period_start, period_end, recorded_by)
    VALUES (${paymentId}, ${shopId}, 'renewal', 1900, 'bank_transfer', ${today}, ${today}, ${today} + 30, ${recordedBy})`);
  const [counter] = rows<{ last: number }>(
    await q.execute(sql`INSERT INTO invoice_counter (id, last) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET last = invoice_counter.last + 1 RETURNING last`),
  );
  const seq = Number(counter?.last);
  const id = newId();
  await q.execute(sql`INSERT INTO invoices (id, number, seq, shop_id, payment_id, issued_on, supply_date, description,
      total_pence, net_pence, supplier, customer, billing_email)
    VALUES (${id}, ${`MOZ-${String(seq).padStart(6, "0")}`}, ${seq}, ${shopId}, ${paymentId}, ${today}, ${today},
      'Moz Rewards monthly plan', 1900, 1900, '{"name":"S"}'::jsonb, '{"legalName":"C"}'::jsonb, 'owner@example.com')`);
  return { id, seq, paymentId };
}

describe("[P2-09] migration 0053 walls", () => {
  let owner: { userId: string; role: AdminRole };
  let finance: { userId: string; role: AdminRole };
  let support: { userId: string; role: AdminRole };
  let moderator: { userId: string; role: AdminRole };

  beforeEach(async () => {
    owner = await admin("owner");
    finance = await admin("finance");
    support = await admin("support");
    moderator = await admin("moderator");
  });

  it("[P2-09] moderators can't read applications; owner, support and finance can", async () => {
    const appId = await makeApplication();
    const count = (who: typeof owner) =>
      as(
        who,
        async (q) =>
          rows(await q.execute(sql`SELECT id FROM applications WHERE id = ${appId}`)).length,
      );
    expect(await count(moderator)).toBe(0);
    expect(await count(owner)).toBe(1);
    expect(await count(support)).toBe(1);
    expect(await count(finance)).toBe(1);
  });

  it("[P2-09] approve only by owner/finance, reject only by owner/support, as themself, once", async () => {
    const appId = await makeApplication();
    const reject = (who: typeof owner, by = who.userId) =>
      as(who, (q) =>
        q.execute(sql`UPDATE applications SET status = 'rejected', rejection_reason = 'Not a UK business, sorry.',
          reviewed_by = ${by}, reviewed_at = now() WHERE id = ${appId}`),
      );
    expect(await pgCode(() => reject(finance))).toBe("42501");
    expect(await pgCode(() => as(support, (q) => approve(q, appId, newId(), support.userId)))).toBe(
      "42501",
    );
    expect(await pgCode(() => reject(support, owner.userId))).toBe("42501");
    expect(await pgCode(() => reject(support))).toBeUndefined();
    // Decided: nobody changes it again (the UPDATE sees no row).
    const again = await as(owner, (q) => approve(q, appId, newId(), owner.userId));
    expect(rows(again)).toHaveLength(0);
  });

  it("[P2-09] H1: finance inserts a shop, tag, programme, plan and owner invite only for the application it approved in this transaction", async () => {
    const appId = await makeApplication();
    const shopId = newId();
    // Without the approval in the same transaction: refused.
    expect(await pgCode(() => as(finance, (q) => insertShop(q, shopId)))).toBe("42501");
    // With it: the whole chain goes in.
    await as(finance, async (q) => {
      expect(rows(await approve(q, appId, shopId, finance.userId))).toHaveLength(1);
      await insertShop(q, shopId);
      await q.execute(
        sql`INSERT INTO nfc_tags (id, shop_id, tag_uid) VALUES (${newId()}, ${shopId}, '04A1B2C3D4E5F6')`,
      );
      await q.execute(
        sql`INSERT INTO plans (shop_id, type, starts_on, expires_on) VALUES (${shopId}, 'monthly', ${today}, ${today} + 30)`,
      );
      await q.execute(sql`INSERT INTO staff_invites (id, shop_id, email, role, token_hash, expires_at, invited_by)
        VALUES (${newId()}, ${shopId}, 'owner@example.com', 'owner', ${"a".repeat(43)}, now() + interval '7 days', ${finance.userId})`);
    });
    // A different shop in a transaction that approved this one: refused.
    const app2 = await makeApplication();
    expect(
      await pgCode(() =>
        as(finance, async (q) => {
          await approve(q, app2, newId(), finance.userId);
          await insertShop(q, newId());
        }),
      ),
    ).toBe("42501");
    // Finance never edits an existing shop, nor invites an owner to one.
    const other = await makeShop();
    const edited = await as(finance, (q) =>
      q.execute(sql`UPDATE shops SET name = 'Taken' WHERE id = ${other.id} RETURNING id`),
    );
    expect(rows(edited)).toHaveLength(0);
    expect(
      await pgCode(() =>
        as(finance, (q) =>
          q.execute(sql`INSERT INTO staff_invites (id, shop_id, email, role, token_hash, expires_at, invited_by)
            VALUES (${newId()}, ${other.id}, 'x@example.com', 'owner', ${"b".repeat(43)}, now() + interval '7 days', ${finance.userId})`),
        ),
      ),
    ).toBe("42501");
    // Support keeps its existing shop write (P1-01, not widened or narrowed) but can't give a shop a plan.
    expect(
      await pgCode(() =>
        as(support, (q) =>
          q.execute(
            sql`INSERT INTO plans (shop_id, type, starts_on) VALUES (${other.id}, 'lifetime', ${today})`,
          ),
        ),
      ),
    ).toBe("42501");
  });

  it("[P2-09] HIGH-1: an approval names a new shop; naming an existing one is refused, so it can't unlock writes to it", async () => {
    const existing = await makeShop();
    for (const who of [finance, owner]) {
      const appId = await makeApplication();
      // Approving with an existing shop's id would make app_activating(existing) true for the transaction.
      expect(await pgCode(() => as(who, (q) => approve(q, appId, existing.id, who.userId)))).toBe(
        "42501",
      );
      // Nothing was decided: the application is still pending.
      const [row] = rows<{ status: string }>(
        await db().execute(sql`SELECT status FROM applications WHERE id = ${appId}`),
      );
      expect(row?.status).toBe("pending");
    }
    // So the chain that would follow is refused too: no owner invite, tag or plan for the existing shop.
    const appId = await makeApplication();
    expect(
      await pgCode(() =>
        as(finance, async (q) => {
          await approve(q, appId, existing.id, finance.userId);
          await q.execute(sql`INSERT INTO staff_invites (id, shop_id, email, role, token_hash, expires_at, invited_by)
            VALUES (${newId()}, ${existing.id}, 'x@example.com', 'owner', ${"h".repeat(43)}, now() + interval '7 days', ${finance.userId})`);
        }),
      ),
    ).toBe("42501");
    // The legitimate order still passes: approve naming a fresh id, then create that shop.
    const shopId = newId();
    await as(finance, async (q) => {
      expect(rows(await approve(q, appId, shopId, finance.userId))).toHaveLength(1);
      await insertShop(q, shopId);
    });
    const [done] = rows<{ status: string; shop_id: string }>(
      await db().execute(sql`SELECT status, shop_id FROM applications WHERE id = ${appId}`),
    );
    expect(done).toEqual({ status: "approved", shop_id: shopId });
  });

  it("[P2-09] M2: payments and invoices are append-only for every role; only the worker fills the PDF columns, emailed_at once", async () => {
    const shop = await makeShop();
    const inv = await as(finance, (q) => issueInvoice(q, shop.id, finance.userId));
    // Even the owner connection can't change or delete them (no role early-return).
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE payments SET amount_pence = 1 WHERE id = ${inv.paymentId}`),
      ),
    ).toBe("23001");
    expect(
      await pgCode(() => db().execute(sql`DELETE FROM payments WHERE id = ${inv.paymentId}`)),
    ).toBe("23001");
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE invoices SET total_pence = 1, net_pence = 1 WHERE id = ${inv.id}`),
      ),
    ).toBe("42501");
    expect(await pgCode(() => db().execute(sql`DELETE FROM invoices WHERE id = ${inv.id}`))).toBe(
      "23001",
    );
    // The web role has no UPDATE on invoices at all.
    expect(
      await pgCode(() =>
        as(owner, (q) => q.execute(sql`UPDATE invoices SET pdf_key = 'x' WHERE id = ${inv.id}`)),
      ),
    ).toBe("42501");
    // The worker sets the PDF columns, then emailed_at once.
    const worker = systemScope("test: invoice pdf columns");
    await withScope(worker, (q) =>
      q.execute(
        sql`UPDATE invoices SET pdf_key = 'invoices/a.pdf', pdf_ready_at = now() WHERE id = ${inv.id}`,
      ),
    );
    await withScope(worker, (q) =>
      q.execute(sql`UPDATE invoices SET emailed_at = now() WHERE id = ${inv.id}`),
    );
    expect(
      await pgCode(() =>
        withScope(worker, (q) =>
          q.execute(
            sql`UPDATE invoices SET emailed_at = now() + interval '1 day' WHERE id = ${inv.id}`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(worker, (q) =>
          q.execute(sql`UPDATE invoices SET description = 'x' WHERE id = ${inv.id}`),
        ),
      ),
    ).toBe("42501");
    // Shops with money records can't be deleted (6-year retention).
    expect(await pgCode(() => db().execute(sql`DELETE FROM shops WHERE id = ${shop.id}`))).toBe(
      "23503",
    );
  });

  it("[P2-09] the counter is gap-free: a number without its invoice fails at commit, a rollback gives the number back", async () => {
    const shop = await makeShop();
    const first = await as(owner, (q) => issueInvoice(q, shop.id, owner.userId));
    expect(
      await pgCode(() =>
        as(owner, (q) =>
          q.execute(sql`INSERT INTO invoice_counter (id, last) VALUES (1, 1)
            ON CONFLICT (id) DO UPDATE SET last = invoice_counter.last + 1`),
        ),
      ),
    ).toBe("23000");
    expect(
      await pgCode(() =>
        as(owner, (q) => q.execute(sql`UPDATE invoice_counter SET last = last + 2 WHERE id = 1`)),
      ),
    ).toBe("42501");
    // An invoice number other than the counter's next one is refused.
    expect(
      await pgCode(() =>
        as(owner, async (q) => {
          const inv = await issueInvoice(q, shop.id, owner.userId);
          await q.execute(sql`INSERT INTO invoices (id, number, seq, shop_id, payment_id, issued_on, supply_date,
            description, total_pence, net_pence, supplier, customer, billing_email)
            VALUES (${newId()}, 'MOZ-000099', 99, ${shop.id}, ${inv.paymentId}, ${today}, ${today}, 'x', 1, 1,
            '{}'::jsonb, '{}'::jsonb, 'a@example.com')`);
        }),
      ),
    ).toBe("42501");
    const next = await as(finance, (q) => issueInvoice(q, shop.id, finance.userId));
    expect(next.seq).toBe(first.seq + 1);
    // Support and moderators can't take a number.
    expect(await pgCode(() => as(support, (q) => issueInvoice(q, shop.id, support.userId)))).toBe(
      "42501",
    );
  });

  it("[P2-09] a paid date in the future or more than a year back is refused; recorded_by is the caller", async () => {
    const shop = await makeShop();
    const pay = (who: typeof owner, paidOn: ReturnType<typeof sql>, by = who.userId) =>
      as(who, (q) =>
        q.execute(sql`INSERT INTO payments (id, shop_id, kind, amount_pence, method, paid_on, period_start, recorded_by)
          VALUES (${newId()}, ${shop.id}, 'renewal', 1900, 'cash', ${paidOn}, ${today}, ${by})`),
      );
    expect(await pgCode(() => pay(finance, sql`${today} + 1`))).toBe("23514");
    expect(await pgCode(() => pay(finance, sql`${today} - 367`))).toBe("23514");
    expect(await pgCode(() => pay(finance, today, owner.userId))).toBe("42501");
    expect(await pgCode(() => pay(support, today))).toBe("42501");
    expect(await pgCode(() => pay(finance, sql`${today} - 365`))).toBeUndefined();
  });

  it("[P2-09] invoices: the shop's own owner reads them; its staff, another shop's owner and support don't", async () => {
    const shop = await makeShop();
    const otherShop = await makeShop();
    const inv = await as(finance, (q) => issueInvoice(q, shop.id, finance.userId));
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const staffUser = await makeUser();
    await makeStaff(shop.id, staffUser.id, "staff");
    const otherOwner = await makeUser();
    await makeStaff(otherShop.id, otherOwner.id, "owner");
    const visible = (scope: Parameters<typeof withScope>[0]) =>
      withScope(
        scope,
        async (q) =>
          rows(await q.execute(sql`SELECT id FROM invoices WHERE id = ${inv.id}`)).length,
      );
    expect(
      await visible(mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" })),
    ).toBe(1);
    expect(
      await visible(mintShopScope({ userId: staffUser.id, shopId: shop.id, role: "staff" })),
    ).toBe(0);
    expect(
      await visible(mintShopScope({ userId: otherOwner.id, shopId: otherShop.id, role: "owner" })),
    ).toBe(0);
    expect(await visible(mintAdminScope(support))).toBe(0);
    expect(await visible(mintAdminScope(owner))).toBe(1);
  });

  it("[P2-09] H2: invoice settings are written by the admin owner only and read by owner/finance", async () => {
    const write = (who: typeof owner) =>
      as(who, (q) =>
        q.execute(sql`INSERT INTO invoice_settings (id, supplier_name, supplier_address, company_number, updated_by)
          VALUES (1, 'Moz Rewards Ltd', '1 High St, London', '12345678', ${who.userId})
          ON CONFLICT (id) DO UPDATE SET supplier_name = excluded.supplier_name, updated_by = excluded.updated_by,
            updated_at = now()`),
      );
    expect(await pgCode(() => write(finance))).toBe("42501");
    expect(await pgCode(() => write(moderator))).toBe("42501");
    expect(await pgCode(() => write(owner))).toBeUndefined();
    expect(await pgCode(() => write(owner))).toBeUndefined();
    const read = (who: typeof owner) =>
      as(who, async (q) => rows(await q.execute(sql`SELECT id FROM invoice_settings`)).length);
    expect(await read(finance)).toBe(1);
    expect(await read(moderator)).toBe(0);
    expect(await read(support)).toBe(0);
    // L2: the worker reads the details for the invoice PDF but never writes them (it bypasses RLS, so the grant is
    // the wall).
    const worker = systemScope("test: invoice settings");
    expect(
      await pgCode(() =>
        withScope(worker, (q) =>
          q.execute(sql`INSERT INTO invoice_settings (id, supplier_name, supplier_address, company_number)
            VALUES (2, 'Rogue Ltd', '1 Rogue St', '87654321')`),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(worker, (q) =>
          q.execute(sql`UPDATE invoice_settings SET supplier_name = 'Rogue Ltd' WHERE id = 1`),
        ),
      ),
    ).toBe("42501");
    expect(
      await withScope(
        worker,
        async (q) => rows(await q.execute(sql`SELECT id FROM invoice_settings`)).length,
      ),
    ).toBe(1);
  });

  it("[P2-09] M5: admin owner/support re-issue an owner invite only while the shop has no active owner", async () => {
    const shop = await makeShop();
    const inviteId = newId();
    await db()
      .execute(sql`INSERT INTO staff_invites (id, shop_id, email, role, token_hash, expires_at, invited_by)
      VALUES (${inviteId}, ${shop.id}, 'owner@example.com', 'owner', ${"c".repeat(43)}, now() + interval '7 days', ${owner.userId})`);
    const reissue = (who: typeof owner, hash: string) =>
      as(
        who,
        async (q) =>
          rows(
            await q.execute(sql`UPDATE staff_invites SET token_hash = ${hash}, expires_at = now() + interval '7 days',
            send_count = send_count + 1 WHERE id = ${inviteId} RETURNING id`),
          ).length,
      );
    // Finance only for an owner invite it issued itself (the activation mail job).
    expect(await reissue(finance, "d".repeat(43))).toBe(0);
    await db().execute(
      sql`UPDATE staff_invites SET invited_by = ${finance.userId} WHERE id = ${inviteId}`,
    );
    expect(await reissue(finance, "g".repeat(43))).toBe(1);
    expect(await reissue(support, "e".repeat(43))).toBe(1);
    // Anything beyond a re-send is refused by the guard.
    expect(
      await pgCode(() =>
        as(owner, (q) =>
          q.execute(
            sql`UPDATE staff_invites SET email = 'thief@example.com' WHERE id = ${inviteId}`,
          ),
        ),
      ),
    ).toBe("42501");
    // L3: the re-issue policy is for re-sends only; an admin can't revoke the owner invite through it.
    const revoke = (who: typeof owner) =>
      as(who, (q) =>
        q.execute(sql`UPDATE staff_invites SET revoked_at = now(), revoked_by = ${who.userId}
          WHERE id = ${inviteId} RETURNING id`),
      );
    for (const who of [owner, support, finance]) {
      expect(await pgCode(() => revoke(who))).toBe("42501");
    }
    const [open] = rows<{ revoked_at: string | null }>(
      await db().execute(sql`SELECT revoked_at FROM staff_invites WHERE id = ${inviteId}`),
    );
    expect(open?.revoked_at).toBeNull();
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    expect(await reissue(owner, "f".repeat(43))).toBe(0);
  });

  it("[P2-09] plans: only a monthly expiry moves, and only later; nobody deletes a plan", async () => {
    const appId = await makeApplication();
    const shopId = newId();
    await as(owner, async (q) => {
      await approve(q, appId, shopId, owner.userId);
      await insertShop(q, shopId);
      await q.execute(
        sql`INSERT INTO plans (shop_id, type, starts_on, expires_on) VALUES (${shopId}, 'monthly', ${today}, ${today} + 30)`,
      );
    });
    const move = (who: typeof owner, to: ReturnType<typeof sql>) =>
      as(who, (q) => q.execute(sql`UPDATE plans SET expires_on = ${to} WHERE shop_id = ${shopId}`));
    expect(await pgCode(() => move(finance, sql`${today} + 10`))).toBe("42501");
    expect(await pgCode(() => move(finance, sql`${today} + 60`))).toBeUndefined();
    expect(await pgCode(() => db().execute(sql`DELETE FROM plans WHERE shop_id = ${shopId}`))).toBe(
      "23001",
    );
    const supportMoved = await as(support, (q) =>
      q.execute(
        sql`UPDATE plans SET expires_on = ${today} + 90 WHERE shop_id = ${shopId} RETURNING shop_id`,
      ),
    );
    expect(rows(supportMoved)).toHaveLength(0);
  });

  it("[P2-10] 0056: plan_reminders are written by the worker only and read by admins; the shop team sees none", async () => {
    const ownerUser = await makeUser();
    const shop = await makeShop();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const worker = systemScope("test: plan reminders");
    const insert = (q: Executor) =>
      q.execute(
        sql`INSERT INTO plan_reminders (shop_id, expires_on, days_before) VALUES (${shop.id}, ${today} + 14, 14)`,
      );
    expect(await pgCode(() => as(owner, insert))).toBe("42501");
    expect(await pgCode(() => withScope(worker, insert))).toBeUndefined();
    const visible = async (scope: Parameters<typeof withScope>[0]) =>
      rows(
        await withScope(scope, (q) =>
          q.execute(sql`SELECT days_before FROM plan_reminders WHERE shop_id = ${shop.id}`),
        ),
      ).length;
    expect(
      await visible(mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" })),
    ).toBe(0);
    expect(await visible(mintAdminScope(support))).toBe(1);
    expect(
      await pgCode(() =>
        as(owner, (q) => q.execute(sql`DELETE FROM plan_reminders WHERE shop_id = ${shop.id}`)),
      ),
    ).toBe("42501");
  });

  it("[P2-10] 0056: expiry_set_on defaults to today at activation and moves with a renewal's expiry", async () => {
    const appId = await makeApplication();
    const shopId = newId();
    await as(finance, async (q) => {
      await approve(q, appId, shopId, finance.userId);
      await insertShop(q, shopId);
      await q.execute(
        sql`INSERT INTO plans (shop_id, type, starts_on, expires_on) VALUES (${shopId}, 'monthly', ${today} - 5, ${today} + 30)`,
      );
    });
    const setOn = async () =>
      rows<{ d: string }>(
        await db().execute(
          sql`SELECT (expiry_set_on = ${today}) AS d FROM plans WHERE shop_id = ${shopId}`,
        ),
      )[0]?.d;
    expect(await setOn()).toBe(true);
    expect(
      await pgCode(() =>
        as(finance, (q) =>
          q.execute(
            sql`UPDATE plans SET expires_on = ${today} + 60, expiry_set_on = ${today} WHERE shop_id = ${shopId}`,
          ),
        ),
      ),
    ).toBeUndefined();
  });
});
