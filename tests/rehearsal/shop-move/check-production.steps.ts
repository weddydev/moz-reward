import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as myReceipt from "@/app/api/me/receipts/[receiptId]/pdf/route";
import { newId } from "@/lib/id";
import { acceptStaffInvite } from "@/server/auth/staff-invite";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { sendShopActivated } from "@/server/jobs/billing-mail";
import { checkAward } from "@/server/jobs/fraud-award-check";
import { sweepDeviceSignals } from "@/server/jobs/fraud-device-sweep";
import { renderReceiptJob } from "@/server/jobs/receipt-pdf-job";
import { openField, parseKeyring } from "@/server/security/field-crypto";
import { fieldKeyring, profilePhoneContext } from "@/server/security/field-keys";
import { purposeKey } from "@/server/security/keys";
import { resendOwnerInvite } from "@/server/services/applications";
import { runIntegrityCheck } from "@/server/services/integrity-job";
import { phoneBlindIndexWith } from "@/server/services/phone";
import { runPlanStates } from "@/server/services/plan-states-job";
import { runPointsExpiry } from "@/server/services/points-expiry-job";
import { approvedVisit } from "@/server/testing/visits";
import { openDatabase, readFacts } from "./facts";
import { makeAdmin, makeUser } from "../../fixtures/factories";
import { latestEmailTo } from "../../support/mailpit";
import { everything } from "../../support/shop-move";

/** Production after the import, before the undo: what the plan's §11 promises of the people, and the jobs on them. */
const JOBS = systemScope("shop-move rehearsal");
const facts = readFacts();
beforeAll(openDatabase);

const one = async (q: ReturnType<typeof sql>): Promise<Record<string, unknown>> =>
  [...(await db().execute(q))][0] ?? {};

describe("[P6-01] rehearsal: production after the import", () => {
  it("phones open with production's key only, and its own index finds them", async () => {
    const line = /^DATA_ENCRYPTION_KEY='?([^'\n]+)/m.exec(
      readFileSync(process.env["REHEARSAL_STAGING_KEYS"] ?? "", "utf8"),
    );
    const staging = parseKeyring({ key: line?.[1] ?? "" });
    const rows = await db()
      .select()
      .from(schema.customerProfiles)
      .where(sql`phone_enc IS NOT NULL`);
    expect(rows.length).toBeGreaterThan(20);
    for (const r of rows) {
      const sealed = { keyId: r.phoneKeyId ?? "", ciphertext: r.phoneEnc ?? "" };
      const phone = openField(fieldKeyring(), sealed, profilePhoneContext(r.userId));
      expect(r.phoneHash).toBe(phoneBlindIndexWith(purposeKey("blind-index"), phone));
      expect(() => openField(staging, sealed, profilePhoneContext(r.userId))).toThrow();
      if (r.userId === facts.member.id) expect(phone).toBe(facts.member.phone);
    }
  });

  it("whoever was left out is nowhere; every no is still a no", async () => {
    const all = [...(await everything()).values()].flat().join("\n");
    expect(facts.leftOut.filter((s) => all.includes(s))).toEqual([]);
    for (const id of [facts.objector, facts.former])
      expect(await one(sql`SELECT name FROM users WHERE id = ${id}`)).toEqual({
        name: "Former member",
      });
    const no = facts.refuser.membershipId;
    expect(
      await one(sql`SELECT marketing_opt_in AS opted,
        (SELECT count(*)::int FROM marketing_consents WHERE membership_id = ${no} AND NOT opted_in) AS records
        FROM memberships WHERE id = ${no}`),
    ).toEqual({ opted: false, records: 1 });
    expect(
      await one(sql`SELECT p.offers, m.muted, m.marketing_opt_in AS opted FROM notification_preferences p
        JOIN memberships m USING (user_id) WHERE p.user_id = ${facts.noOffers}`),
    ).toEqual({ offers: false, muted: true, opted: null });
    expect(
      await one(sql`SELECT count(*)::int AS yes FROM memberships
      WHERE marketing_opt_in AND shop_id = ANY(${sql.param(facts.shops)}::uuid[])`),
    ).toEqual({ yes: 0 });
  });

  it("the expiry, plan, integrity and fraud jobs change nothing they shouldn't", async () => {
    const quiet = ["outbox", "job_heartbeats", "fraud_cursors"];
    const state = async () =>
      new Map([...(await everything())].filter(([t]) => !quiet.includes(t)));
    const before = await state();
    expect(await runPointsExpiry(JOBS)).toMatchObject({
      warned30: 0,
      warned7: 0,
      expired: 0,
      forfeited: 0,
    });
    expect(await runPlanStates(JOBS)).toMatchObject({
      transitioned: 0,
      reminded14: 0,
      reminded7: 0,
    });
    expect(await runIntegrityCheck(JOBS)).toMatchObject({ skipped: false, issues: 0 });
    await sweepDeviceSignals();
    expect(await state()).toEqual(before);
    // The warning sent on staging counts here: 30 days' notice from then, so day 20 takes nothing and day 24 warns again.
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
    const later = await runPointsExpiry(JOBS, inDays(20));
    expect(later).toMatchObject({ warned30: 0, warned7: 0, expired: 0 });
    const last = await runPointsExpiry(JOBS, inDays(24));
    expect(last).toMatchObject({ warned30: 0, warned7: 1, expired: 0 });
  });

  it("the owner comes back through the re-sent invite, awards points, and no flag is raised", async () => {
    const { owner } = facts;
    const [shopId] = facts.shops;
    if (!shopId) throw new Error("no shop");
    const team = () =>
      one(sql`SELECT count(*)::int AS n FROM shop_staff WHERE shop_id = ${shopId} AND active`);
    expect(await team()).toEqual({ n: 0 });
    const invite = await one(sql`SELECT id, email FROM staff_invites WHERE shop_id = ${shopId}`);
    expect(invite["email"]).toBe(owner.email);
    const support = await makeUser({ password: null });
    await makeAdmin(support.id, "support");
    const admin = mintAdminScope({ userId: support.id, role: "support" });
    expect(
      await resendOwnerInvite(admin, { applicationId: owner.applicationId, ip: "local" }),
    ).toEqual({ queued: true });
    expect(await sendShopActivated(admin, String(invite["id"]))).toBe("sent");
    const mail = await latestEmailTo(owner.email);
    await db()
      .insert(schema.twoFactors)
      .values({ userId: owner.id, secret: "unused", backupCodes: "unused", verified: true });
    await db()
      .update(schema.users)
      .set({ twoFactorEnabled: true })
      .where(eq(schema.users.id, owner.id));
    await acceptStaffInvite({
      token: /token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? "",
      session: {
        user: { ...owner, twoFactorEnabled: true },
        session: { id: newId(), createdAt: new Date(), mfaVerified: true },
      } as unknown as Parameters<typeof acceptStaffInvite>[0]["session"],
      ip: "local",
    });
    expect(await team()).toEqual({ n: 1 });

    const last = await one(
      sql`SELECT max(number)::int AS n FROM receipts WHERE shop_id = ${shopId}`,
    );
    const { member } = facts;
    const visit = await approvedVisit(
      { id: member.membershipId, userId: member.id, shopId },
      { amountPence: 200 },
    );
    expect(visit.receiptNumber).toBe(Number(last["n"]) + 1);
    const asked = await one(
      sql`SELECT request_id AS id FROM receipts WHERE id = ${visit.receiptId}`,
    );
    const scope = mintShopScope({ userId: owner.id, shopId, role: "owner" });
    expect(
      await checkAward({ receiptId: visit.receiptId, requestId: String(asked["id"]) }, scope),
    ).toEqual({ receiptId: visit.receiptId, flagged: false });
    expect(await one(sql`SELECT count(*)::int AS n FROM fraud_flags`)).toEqual({ n: 0 });
    expect(await runIntegrityCheck(JOBS)).toMatchObject({ skipped: false, issues: 0 });
  });

  it("a moved receipt has no file yet; its first download makes one, the next one gets it", async () => {
    const { member } = facts;
    const receipt = await one(sql`SELECT r.id, r.pdf_key FROM receipts r
      WHERE r.membership_id = ${member.membershipId} ORDER BY r.number LIMIT 1`);
    expect(receipt["pdf_key"]).toBeNull();
    const receiptId = String(receipt["id"]);
    const who = await loadPrincipal({
      userId: member.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const download = () =>
      runAsPrincipal(who, () =>
        myReceipt.GET(new Request(`http://localhost:3000/api/me/receipts/${receiptId}/pdf`), {
          params: Promise.resolve({ receiptId }),
        }),
      );
    const first = await download();
    expect(await first.json()).toMatchObject({ error: { code: "NOT_READY" } });
    const queued =
      await one(sql`SELECT scope_kind AS kind, scope_user_id AS "userId", scope_shop_id AS "shopId"
      FROM outbox WHERE queue = 'pdf' AND payload -> 'data' ->> 'receiptId' = ${receiptId}`);
    expect(queued).toMatchObject({ kind: "customer", userId: member.id });
    expect(
      await renderReceiptJob({ receiptId }, mintCustomerScope({ userId: member.id })),
    ).toHaveProperty("bytes");
    const res = await download();
    expect(res.status).toBe(200);
    expect(
      Buffer.from(await res.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe("%PDF-");
  });
});
