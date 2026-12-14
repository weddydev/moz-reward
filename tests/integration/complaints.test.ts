import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPLAINT,
  COMPLAINT_MESSAGES,
  type ComplaintAbout,
  complaintInput,
  complaintReference,
} from "@/lib/complaints";
import { newId } from "@/lib/id";
import {
  type AdminScope,
  type CustomerScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, dataComplaints, sessions, users } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { insertOwnComplaint } from "@/server/repos/complaints";
import { readDsarData } from "@/server/repos/dsar";
import { lockOwnAccount } from "@/server/repos/memberships";
import { purgeBatch } from "@/server/repos/retention";
import type { limitOrThrow } from "@/server/security/rate-limit";
import { startOwnDeletion } from "@/server/services/account-deletion";
import {
  listComplaintsForAdmin,
  listMyComplaints,
  makeOwnComplaint,
  progressComplaint,
  readComplaintForAdmin,
  sweepComplaintsDue,
} from "@/server/services/complaints";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

const alerts = vi.hoisted(() => ({ opsAlert: vi.fn(), securityAlert: vi.fn() }));
vi.mock("@/server/security/alert", () => alerts);

/**
 * P5-01 step E, C-314 (COMPLIANCE §2.5, COMPLAINTS_PROCESS; plan docs/plans/p5-01.md §13, design check [17]–[28];
 * drizzle/0140): a customer makes a data protection complaint from Privacy and data; it is recorded with a 30-day
 * acknowledgement date; an admin owner or support acknowledges and closes it, forward only and never their own. The
 * database repeats every rule (server values, limits, forward-only, the text fixed), erasure removes the text and keeps
 * the pseudonymous record, the retention job removes a closed one only 3 years on, and the DSAR export carries it.
 */
const IP = "203.0.113.77";
const DAY = 86_400_000;
const TEXT = "You kept emailing me offers after I said no in the shop.";

/** The burst bucket left out where a test makes several complaints in a row (one test proves the real one). */
const noBurst = (() => Promise.resolve({})) as unknown as typeof limitOrThrow;

beforeEach(() => {
  alerts.opsAlert.mockClear();
});

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

/** The database's own refusal (Drizzle wraps the Postgres error; its reason is the cause). */
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause;
    return cause?.message ?? String(err);
  }
  throw new Error("expected the database to refuse");
}

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

async function customer(name = "Cora Plaint") {
  const shop = await makeShop({ status: "active" });
  await makeProgramme(shop.id, 1_000);
  const user = await makeUser({ password: null, name });
  const profile = await makeCustomerProfile(user.id, { fullName: name });
  await makeMembership(user.id, shop.id);
  return { user, profile, scope: mintCustomerScope({ userId: user.id }) };
}

const make = (scope: CustomerScope, details = TEXT, about: ComplaintAbout = "marketing") =>
  makeOwnComplaint(scope, { about, details, ip: IP }, noBurst);

const row = async (id: string) =>
  (await db().select().from(dataComplaints).where(eq(dataComplaints.id, id)))[0];

/** A complaint inserted as the table's owner (test set-up is not held by the guard's server values). */
async function seeded(
  userId: string,
  over: Partial<typeof dataComplaints.$inferInsert> = {},
): Promise<string> {
  const id = newId();
  await db()
    .insert(dataComplaints)
    .values({ id, userId, about: "other", details: TEXT, ...over });
  return id;
}

describe("[P5-01] C-314 a customer makes a data protection complaint", () => {
  it("[P5-01] records it open, due in 30 days, audited with the id only, and alerts support", async () => {
    const c = await customer();
    const before = Date.now();
    const made = await make(c.scope);
    const saved = await row(made.id);
    expect(saved).toMatchObject({
      userId: c.user.id,
      about: "marketing",
      status: "open",
      details: TEXT,
    });
    expect(saved?.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(saved!.ackDueAt.getTime() - saved!.createdAt.getTime()).toBe(COMPLAINT.ackDays * DAY);
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "customer.complaint_made"), eq(auditLogs.entityId, made.id)));
    expect(entry?.meta).toEqual({ complaintId: made.id });
    expect(JSON.stringify(entry)).not.toContain("emailing");
    expect(alerts.opsAlert).toHaveBeenCalledWith("complaint.received", { complaintId: made.id });
  });

  it("[P5-01] the list shows the customer's own complaints only, newest first, without the text", async () => {
    const c = await customer();
    const other = await customer();
    const first = await make(c.scope);
    const second = await make(c.scope, "A shop showed my phone number to someone.", "shop");
    await make(other.scope);
    const mine = await listMyComplaints(c.scope);
    expect(mine.map((m) => m.id)).toEqual([second.id, first.id]);
    expect(Object.keys(mine[0] ?? {})).not.toContain("details");
  });

  it("[P5-01] the database sets every server value, whatever the caller sends", async () => {
    const c = await customer();
    const id = newId();
    // Straight through RLS as the customer, with values the service never sends.
    expect(
      await refusal(() =>
        withScope(c.scope, (q) =>
          q.execute(sql`INSERT INTO public.data_complaints (id, user_id, about, details, status)
                      VALUES (${id}, ${c.user.id}, 'other', ${TEXT}, 'closed')`),
        ),
      ),
    ).toMatch(/permission denied/);
    const other = await customer();
    expect(
      await refusal(() =>
        withScope(c.scope, (q) =>
          q.execute(sql`INSERT INTO public.data_complaints (id, user_id, about, details)
                      VALUES (${id}, ${other.user.id}, 'other', ${TEXT})`),
        ),
      ),
    ).toMatch(/row-level security/);
    // The customer can't move their own complaint on or rewrite it.
    const made = await make(c.scope);
    await withScope(c.scope, (q) =>
      q.execute(sql`UPDATE public.data_complaints SET status = 'closed' WHERE id = ${made.id}`),
    ).catch(() => undefined);
    expect((await row(made.id))?.status).toBe("open");
  });

  it("[P5-01] the text is cleaned and held to 10–2,000 characters, as the database checks it", async () => {
    const c = await customer();
    // The action's input (as the form sends it) cleans the text the way the database's CHECK counts it.
    const input = complaintInput.parse({
      about: "other",
      details: "  Bad\u202E use of\u200B my data\r\nplease  ",
    });
    const made = await make(c.scope, input.details);
    expect((await row(made.id))?.details).toBe("Bad use of my data\nplease");
    // The database refuses what the form would refuse.
    for (const details of ["too short", "x".repeat(COMPLAINT.maxChars + 1)]) {
      expect(
        await refusal(() =>
          withScope(c.scope, (q) =>
            q.execute(sql`INSERT INTO public.data_complaints (id, user_id, about, details)
                        VALUES (${newId()}, ${c.user.id}, 'other', ${details})`),
          ),
        ),
      ).toMatch(/data_complaints_details/);
    }
  });

  it("[P5-01] at most 5 unresolved at once (service and database), and once a minute", async () => {
    const c = await customer();
    for (let i = 0; i < COMPLAINT.maxUnresolved; i += 1) await make(c.scope);
    const refused = await appError(() => make(c.scope));
    expect(refused).toMatchObject({ code: "CONFLICT", message: COMPLAINT_MESSAGES.tooMany });
    // Past the service's count, the guard refuses too.
    expect(
      await refusal(() =>
        withScope(c.scope, (q) =>
          q.execute(sql`INSERT INTO public.data_complaints (id, user_id, about, details)
                      VALUES (${newId()}, ${c.user.id}, 'other', ${TEXT})`),
        ),
      ),
    ).toMatch(/too many unresolved/);
    // The burst bucket: a second complaint within the minute is refused before anything is read.
    const d = await customer();
    await makeOwnComplaint(d.scope, { about: "other", details: TEXT, ip: IP });
    const fast = await appError(() =>
      makeOwnComplaint(d.scope, { about: "other", details: TEXT, ip: IP }),
    );
    expect(fast.code).toBe("RATE_LIMITED");
  });

  it("[P5-01] refused while the account is being deleted", async () => {
    const c = await customer();
    await db()
      .insert(sessions)
      .values({
        userId: c.user.id,
        token: `cmp_${newId()}`,
        expiresAt: new Date(Date.now() + DAY),
      });
    await startOwnDeletion(c.scope, { sessionCreatedAt: new Date(), ip: IP });
    const refused = await appError(() => make(c.scope));
    expect(refused).toMatchObject({ code: "CONFLICT", message: COMPLAINT_MESSAGES.deleting });
  });
});

describe("[P5-01] C-314 admin owner and support handle complaints", () => {
  it("[P5-01] the queue lists open and acknowledged ones by due date, overdue marked, never the text", async () => {
    const support = await admin("support");
    const c = await customer();
    const old = await seeded(c.user.id, { createdAt: new Date(Date.now() - 40 * DAY) });
    const fresh = await make(c.scope);
    const { items } = await listComplaintsForAdmin(support);
    const mine = items.filter((i) => i.userId === c.user.id);
    expect(mine.map((i) => [i.id, i.overdue])).toEqual([
      [old, true],
      [fresh.id, false],
    ]);
    for (const item of mine) expect(Object.keys(item)).not.toContain("details");
    const [read] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "admin.read"), eq(auditLogs.actorId, support.userId)));
    expect(read?.meta).toMatchObject({ reason: "customers.complaints" });
  });

  it("[P5-01] the detail shows the text and who, audited; other admin roles and unknown ids read as not found", async () => {
    const owner = await admin("owner");
    const c = await customer();
    const made = await make(c.scope);
    const detail = await readComplaintForAdmin(owner, made.id);
    expect(detail).toMatchObject({
      details: TEXT,
      memberId: c.profile.memberId,
      email: c.user.email,
    });
    expect(Object.keys(detail)).not.toContain("phone");
    for (const role of ["finance", "moderator"] as const) {
      expect(
        (
          await appError(() =>
            readComplaintForAdmin(mintAdminScope({ userId: owner.userId, role }), made.id),
          )
        ).code,
      ).toBe("NOT_FOUND");
    }
    expect((await appError(() => readComplaintForAdmin(owner, newId()))).code).toBe("NOT_FOUND");
  });

  it("[P5-01] forward only: acknowledged then closed, stamped and audited; a step back or a repeat is refused", async () => {
    const support = await admin("support");
    const c = await customer();
    const made = await make(c.scope);
    await progressComplaint(support, { id: made.id, to: "acknowledged", ip: IP });
    expect(await row(made.id)).toMatchObject({
      status: "acknowledged",
      acknowledgedBy: support.userId,
    });
    expect(
      (
        await appError(() =>
          progressComplaint(support, { id: made.id, to: "acknowledged", ip: IP }),
        )
      ).code,
    ).toBe("CONFLICT");
    await progressComplaint(support, { id: made.id, to: "closed", ip: IP });
    const closed = await row(made.id);
    expect(closed).toMatchObject({ status: "closed", closedBy: support.userId, details: TEXT });
    expect(closed?.closedAt).not.toBeNull();
    const actions = (
      await db().select().from(auditLogs).where(eq(auditLogs.entityId, made.id))
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["admin.complaint_acknowledged", "admin.complaint_closed"]),
    );
    // Back to open through RLS as the admin: the guard refuses.
    expect(
      await refusal(() =>
        withScope(support, (q) =>
          q.execute(sql`UPDATE public.data_complaints SET status = 'open' WHERE id = ${made.id}`),
        ),
      ),
    ).toMatch(/only moves forward/);
    // Closing an open one acknowledges it too.
    const second = await make(c.scope, "Second complaint about my data.");
    await progressComplaint(support, { id: second.id, to: "closed", ip: IP });
    expect(await row(second.id)).toMatchObject({
      status: "closed",
      acknowledgedBy: support.userId,
    });
  });

  it("[P5-01] an admin never handles their own complaint, and can't change the text", async () => {
    const support = await admin("support");
    const own = await seeded(support.userId);
    const refused = await appError(() =>
      progressComplaint(support, { id: own, to: "acknowledged", ip: IP }),
    );
    expect(refused.code).toBe("FORBIDDEN");
    expect((await row(own))?.status).toBe("open");
    const c = await customer();
    const made = await make(c.scope);
    expect(
      await refusal(() =>
        withScope(support, (q) =>
          q.execute(
            sql`UPDATE public.data_complaints SET details = 'rewritten by an admin' WHERE id = ${made.id}`,
          ),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("[P5-01] the daily sweep alerts on open complaints within 7 days of their acknowledgement date", async () => {
    const c = await customer();
    const due = await seeded(c.user.id, { createdAt: new Date("2000-01-01T09:00:00Z") });
    const now = new Date("2000-01-25T09:00:00Z"); // due 31 Jan: 6 days left
    const result = await sweepComplaintsDue(systemScope("test: complaints sweep"), now);
    expect(result.due).toBeGreaterThanOrEqual(1);
    const call = (alerts.opsAlert.mock.calls as unknown[][]).find(
      (c) => c[0] === "complaint.ack_due",
    );
    expect((call?.[1] as { complaintIds: string[] } | undefined)?.complaintIds).toContain(due);
    alerts.opsAlert.mockClear();
    // 8 days before: not yet.
    await sweepComplaintsDue(
      systemScope("test: complaints sweep"),
      new Date("1999-12-01T09:00:00Z"),
    );
    expect(alerts.opsAlert).not.toHaveBeenCalled();
  });
});

describe("[P5-01] C-314 erasure, retention and the DSAR export", () => {
  it("[P5-01] erasure removes the text of every complaint, in any status, and keeps the record", async () => {
    const support = await admin("support");
    const c = await customer();
    const open = await make(c.scope);
    const closed = await seeded(c.user.id, { about: "marketing" });
    await progressComplaint(support, { id: closed, to: "closed", ip: IP });
    await db()
      .insert(sessions)
      .values({
        userId: c.user.id,
        token: `cmp_${newId()}`,
        expiresAt: new Date(Date.now() + DAY),
      });
    const started = await startOwnDeletion(c.scope, { sessionCreatedAt: new Date(), ip: IP });
    await runCustomerEraseJob({ requestId: started.requestId }, c.scope);
    for (const [id, status] of [
      [open.id, "open"],
      [closed, "closed"],
    ] as const) {
      const r = await row(id);
      expect(r).toMatchObject({ status, details: null, about: "marketing" });
      expect(r?.detailsErasedAt).not.toBeNull();
    }
    expect(JSON.stringify(await readComplaintForAdmin(support, open.id))).not.toContain("emailing");
  });

  it("[P5-01] erasure also removes the text of an account with no customer profile (security review HIGH 1)", async () => {
    const user = await makeUser({ password: null, name: "Nora Noprofile" });
    const scope = mintCustomerScope({ userId: user.id });
    const made = await make(scope);
    await db()
      .insert(sessions)
      .values({ userId: user.id, token: `cmp_${newId()}`, expiresAt: new Date(Date.now() + DAY) });
    const started = await startOwnDeletion(scope, { sessionCreatedAt: new Date(), ip: IP });
    await runCustomerEraseJob({ requestId: started.requestId }, scope);
    const r = await row(made.id);
    expect(r).toMatchObject({ status: "open", details: null });
    expect(r?.detailsErasedAt).not.toBeNull();
  });

  it("[P5-01] an erased account can't make a complaint, even past the service's first check (review MEDIUM 2)", async () => {
    const c = await customer();
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, c.user.id));
    const refused = await appError(() => make(c.scope));
    expect(refused).toMatchObject({ code: "CONFLICT", message: COMPLAINT_MESSAGES.deleting });
    expect(await listMyComplaints(c.scope)).toEqual([]);
  });

  it("[P5-01] a complaint still being written holds the erasure until it commits; the erasure then removes its text", async () => {
    const c = await customer();
    await db()
      .insert(sessions)
      .values({
        userId: c.user.id,
        token: `cmp_${newId()}`,
        expiresAt: new Date(Date.now() + DAY),
      });
    const started = await startOwnDeletion(c.scope, { sessionCreatedAt: new Date(), ip: IP });
    let erasing: Promise<unknown> | undefined;
    const id = newId();
    // The service's own steps on one connection (lock_own_account, then the insert), left open while the erasure
    // starts on another: customer_erase's FOR UPDATE on the users row must wait for this KEY SHARE (review MEDIUM 2).
    await transaction(c.scope, async (tx) => {
      expect(await lockOwnAccount(c.scope, tx)).toBe(true);
      await insertOwnComplaint(c.scope, tx, { id, about: "marketing", details: TEXT });
      erasing = runCustomerEraseJob({ requestId: started.requestId }, c.scope);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [w] = await db().execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((w?.n ?? 0) > 0) break;
        if (Date.now() > deadline)
          throw new Error("the erasure never waited for the complaint's lock");
        await new Promise((res) => setTimeout(res, 25));
      }
    });
    await erasing;
    const r = await row(id);
    expect(r).toMatchObject({ status: "open", details: null, about: "marketing" });
    expect(r?.detailsErasedAt).not.toBeNull();
  });

  it("[P5-01] the worker reads only what the export, the sweep and the purge need, never who handled it (review LOW 3)", async () => {
    const readable = await db().execute<{ col: string }>(sql`
      SELECT c.column_name AS col FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'data_complaints'
        AND has_column_privilege('moz_worker', 'public.data_complaints', c.column_name, 'SELECT')
      ORDER BY 1`);
    expect([...readable].map((r) => r.col)).toEqual([
      "about",
      "ack_due_at",
      "acknowledged_at",
      "closed_at",
      "created_at",
      "details",
      "id",
      "status",
      "user_id",
    ]);
  });

  it("[P5-01] no shop-scope read, and a customer never reads someone else's complaint (review LOW 5)", async () => {
    const c = await customer();
    const other = await customer();
    await make(c.scope);
    const shop = await makeShop({ status: "active" });
    const count = async (scope: Parameters<typeof withScope>[0]) =>
      [
        ...(await withScope(scope, (q) =>
          q.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM public.data_complaints WHERE user_id = ${c.user.id}`,
          ),
        )),
      ][0]?.n;
    expect(await count(mintShopScope({ userId: c.user.id, shopId: shop.id, role: "owner" }))).toBe(
      0,
    );
    expect(await count(other.scope)).toBe(0);
    expect(await count(c.scope)).toBe(1);
  });

  it("[P5-01] the retention job removes a closed complaint 3 years after closure; open ones and younger ones stay", async () => {
    const c = await customer();
    const ack = { acknowledgedBy: newId(), closedBy: newId(), status: "closed" as const };
    const oldClosed = await seeded(c.user.id, {
      ...ack,
      acknowledgedAt: new Date(Date.now() - 4 * 365 * DAY),
      closedAt: new Date(Date.now() - (3 * 365 + 2) * DAY),
    });
    const youngClosed = await seeded(c.user.id, {
      ...ack,
      acknowledgedAt: new Date(Date.now() - 400 * DAY),
      closedAt: new Date(Date.now() - 365 * DAY),
    });
    const oldOpen = await seeded(c.user.id, { createdAt: new Date(Date.now() - 5 * 365 * DAY) });
    const worker = systemScope("test: complaints retention");
    while ((await purgeBatch(worker, "dataComplaints", 1_000)) > 0);
    expect(await row(oldClosed)).toBeUndefined();
    expect(await row(youngClosed)).toBeDefined();
    expect(await row(oldOpen)).toBeDefined();
    // The worker's own delete of a younger one is refused by the guard.
    expect(
      await refusal(() =>
        withScope(worker, (q) =>
          q.execute(sql`DELETE FROM public.data_complaints WHERE id = ${oldOpen}`),
        ),
      ),
    ).toMatch(/only 3 years after it was closed/);
  });

  it("[P5-01] the DSAR export carries each complaint with its reference and text, never who handled it", async () => {
    const support = await admin("support");
    const c = await customer();
    const made = await make(c.scope);
    await progressComplaint(support, { id: made.id, to: "acknowledged", ip: IP });
    const data = await readDsarData(systemScope("test: dsar complaints"), c.user.id, () => "");
    expect(data.complaints).toEqual([
      expect.objectContaining({
        reference: complaintReference(made.id),
        about: "marketing",
        details: TEXT,
        status: "acknowledged",
      }),
    ]);
    expect(JSON.stringify(data.complaints)).not.toContain(support.userId);
  });
});
