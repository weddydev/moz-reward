import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  feedback,
  feedbackReplies,
  fraudFlags,
  ledgerEntries,
  offerClaims,
  privateOffers,
  privateOfferTargets,
  receipts,
  rewards,
  savedOffers,
  sessions,
  users,
} from "@/server/db/schema";
import { timedSweep } from "@/server/jobs/handlers";
import { dropExpiredAuditPartitions, partitionMonthsAhead } from "@/server/repos/partitions";
import { dropExpiredNotificationPartitions, purgeBatch } from "@/server/repos/retention";
import { flagInactiveAccounts, runRetention } from "@/server/services/retention-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * P2-13 step F (COMPLIANCE §2.6; plan docs/phases/P2-13-plan.md §7, §9; drizzle/0076): the daily retention purge.
 * Each row rule removes exactly the rows past its period (boundary at period − 1 day / + 1 day), as the worker,
 * guarded by the database; notifications go by whole months only (C-90); fraud flags 24 months after closing
 * (C-103); phone reveals after 12 months (C-116); rejected applications with their notes after 12 months (C-134);
 * an interrupted run resumes; the ledger is never touched; inactive accounts are flagged for review, never deleted.
 */
const SCOPE = systemScope("test: retention purge");

/** `now() − period ± 1 day`: `past` is one day beyond the period (removed), `kept` one day inside it. */
const past = (period: string) => sql.raw(`now() - interval '${period}' - interval '1 day'`);
const kept = (period: string) => sql.raw(`now() - interval '${period}' + interval '1 day'`);

const DENIED = "42501";
const DAY = 86_400_000;

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function exists(table: string, id: string): Promise<boolean> {
  const rows = await db().execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE id = ${id}::uuid`,
  );
  return ([...rows][0]?.n ?? 0) === 1;
}

async function member() {
  const shop = await makeShop();
  await makeProgramme(shop.id);
  const user = await makeUser({ password: null });
  await makeCustomerProfile(user.id);
  const m = await makeMembership(user.id, shop.id);
  return { shop, user, m };
}

async function insertRequest(
  m: { id: string; userId: string; shopId: string },
  status: "rejected" | "expired" | "cancelled" | "approved",
  decidedAt: ReturnType<typeof past>,
): Promise<string> {
  const id = newId();
  await db().execute(sql`
    INSERT INTO point_requests (id, membership_id, user_id, shop_id, idempotency_key, status, requested_at, decided_at,
                                reject_reason, award_gold)
    VALUES (${id}::uuid, ${m.id}::uuid, ${m.userId}::uuid, ${m.shopId}::uuid, ${newId()}::uuid, ${status},
            ${decidedAt} - interval '1 hour', ${decidedAt},
            ${status === "rejected" ? "no_purchase" : null}, ${status === "approved" ? 3 : null})`);
  return id;
}

async function insertApplication(
  status: "rejected" | "pending",
  reviewedAt: ReturnType<typeof past> | null,
): Promise<{ id: string; noteId: string }> {
  const id = newId();
  const noteId = newId();
  const admin = await makeUser();
  await db().execute(sql`
    INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at, status,
                              reviewed_by, reviewed_at, rejection_reason, created_at, dedupe_until)
    VALUES (${id}::uuid, ${`applicant-${id.slice(-8)}@example.com`}, 'Corner Café', 'monthly',
            '{"businessName":"Corner Café"}'::jsonb, ${newId()}::uuid, now() - interval '3 years', ${status},
            ${status === "pending" ? null : admin.id}::uuid, ${reviewedAt},
            ${status === "rejected" ? "Not a UK business address" : null},
            now() - interval '3 years', now() - interval '3 years' + interval '1 day')`);
  await db().execute(sql`
    INSERT INTO application_notes (id, application_id, author_id, body)
    VALUES (${noteId}::uuid, ${id}::uuid, ${admin.id}::uuid, 'Called the applicant: no answer')`);
  return { id, noteId };
}

describe("[P2-13] retention purge: row rules at their boundaries", () => {
  it("removes exactly the rows past their period, keeps the rest, and audits counts only", async () => {
    const { shop, user, m } = await member();
    const staffer = await makeUser();
    await makeStaff(shop.id, staffer.id);
    const opener = await makeAdmin((await makeUser()).id, "support");
    const approver = await makeAdmin((await makeUser()).id, "owner");

    // Magic-link tokens: 24 h after expiry.
    const vPast = newId();
    const vKept = newId();
    await db().execute(sql`
      INSERT INTO verifications (id, identifier, value, expires_at) VALUES
        (${vPast}::uuid, ${`ml-${vPast}`}, 'x', now() - interval '25 hours'),
        (${vKept}::uuid, ${`ml-${vKept}`}, 'x', now() - interval '23 hours')`);

    // Sessions: 30 days after expiry. Device signals: nulled 90 days after the session began.
    const sPast = newId();
    const sKept = newId();
    const sSignalsOld = newId();
    const sSignalsNew = newId();
    await db().execute(sql`
      INSERT INTO sessions (id, token, user_id, expires_at, created_at, ip_address, user_agent) VALUES
        (${sPast}::uuid, ${newId()}, ${user.id}::uuid, ${past("30 days")}, now() - interval '200 days', '203.0.113.1', 'UA'),
        (${sKept}::uuid, ${newId()}, ${user.id}::uuid, ${kept("30 days")}, now() - interval '100 days', '203.0.113.2', 'UA'),
        (${sSignalsOld}::uuid, ${newId()}, ${user.id}::uuid, now() + interval '30 days', ${past("90 days")}, '203.0.113.3', 'UA'),
        (${sSignalsNew}::uuid, ${newId()}, ${user.id}::uuid, now() + interval '30 days', ${kept("90 days")}, '203.0.113.4', 'UA')`);

    // Closed point requests: 24 months after the decision; approved ones stay whatever their age.
    const rRejected = await insertRequest(m, "rejected", past("24 months"));
    const rExpired = await insertRequest(m, "expired", past("24 months"));
    const rCancelled = await insertRequest(m, "cancelled", past("24 months"));
    const rRejectedKept = await insertRequest(m, "rejected", kept("24 months"));
    const rApprovedOld = await insertRequest(m, "approved", past("36 months"));

    // Expiry warnings: 24 months after sending.
    const wPast = newId();
    const wKept = newId();
    await db().execute(sql`
      INSERT INTO points_expiry_warnings (id, membership_id, expires_at, days_before, sent_at) VALUES
        (${wPast}::uuid, ${m.id}::uuid, now() - interval '700 days', 30, ${past("24 months")}),
        (${wKept}::uuid, ${m.id}::uuid, now() - interval '690 days', 30, ${kept("24 months")})`);

    // C-116: phone reveals, 12 months.
    const pPast = newId();
    const pKept = newId();
    await db().execute(sql`
      INSERT INTO phone_reveals (id, shop_id, member_user_id, revealed_by, revealed_at) VALUES
        (${pPast}::uuid, ${shop.id}::uuid, ${user.id}::uuid, ${staffer.id}::uuid, ${past("12 months")}),
        (${pKept}::uuid, ${shop.id}::uuid, ${user.id}::uuid, ${staffer.id}::uuid, ${kept("12 months")})`);

    // C-103: fraud flags, 24 months after closing; an open flag stays however old.
    const fPast = newId();
    const fKept = newId();
    const fOpen = newId();
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE fraud_flags DISABLE TRIGGER fraud_flags_closed_at`);
      await tx.execute(sql`
        INSERT INTO fraud_flags (id, rule, entity, entity_id, status, created_at, closed_at) VALUES
          (${fPast}::uuid, 'award.same_device', 'receipt', ${newId()}::uuid, 'dismissed', now() - interval '3 years', ${past("24 months")}),
          (${fKept}::uuid, 'award.same_device', 'receipt', ${newId()}::uuid, 'confirmed', now() - interval '3 years', ${kept("24 months")}),
          (${fOpen}::uuid, 'award.same_device', 'receipt', ${newId()}::uuid, 'open', now() - interval '5 years', NULL)`);
      await tx.execute(sql`ALTER TABLE fraud_flags ENABLE TRIGGER fraud_flags_closed_at`);
    });

    // C-134: rejected applications with their notes, 12 months after the rejection; pending ones stay.
    const aPast = await insertApplication("rejected", past("12 months"));
    const aKept = await insertApplication("rejected", kept("12 months"));
    const aPending = await insertApplication("pending", null);

    const linkPast = newId();
    const linkKept = newId();
    // P5-14: emailed password links, 30 days after they were asked for.
    await db().execute(sql`
      INSERT INTO password_resets (id, user_id, channel, created_at)
      VALUES (${linkPast}::uuid, ${user.id}::uuid, 'self', ${past("30 days")}),
             (${linkKept}::uuid, ${user.id}::uuid, 'self', ${kept("30 days")})`);

    // Finished recoveries, 24 months after their last change (written past the guard, as the definers would).
    const recPast = newId();
    const recKept = newId();
    await db().transaction(async (tx) => {
      await tx.execute(
        sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_guard`,
      );
      await tx.execute(
        sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_set_updated_at`,
      );
      for (const [id, at] of [
        [recPast, past("24 months")],
        [recKept, kept("24 months")],
      ] as const)
        await tx.execute(sql`
          INSERT INTO account_recoveries (id, user_id, new_email_key, new_email_masked, opened_by, opened_at, status,
                                          cancelled_at, cancel_source, created_at, updated_at)
          VALUES (${id}::uuid, ${user.id}::uuid, ${randomBytes(16).toString("base64url").slice(0, 22)}, 'z***@x.invalid',
                  ${opener.userId}::uuid, ${at}, 'cancelled', ${at}, 'system', ${at}, ${at})`);
      await tx.execute(
        sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_set_updated_at`,
      );
      await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_guard`);
    });

    // Finished data requests, 24 months after finishing; a pending one and one whose file wasn't swept stay.
    const dPast = newId();
    const dKept = newId();
    const dPending = newId();
    const dFileLeft = newId();
    for (const [id, status, at, file] of [
      [dPast, "completed", past("24 months"), null],
      [dKept, "completed", kept("24 months"), null],
      [dPending, "pending", null, null],
      [dFileLeft, "ready", past("24 months"), `dsar/${user.id}/${dFileLeft}.zip`],
    ] as const)
      await db().execute(sql`
        INSERT INTO data_requests (id, user_id, kind, source, requested_by, requested_at, status, finished_at, file_key,
                                   created_at, updated_at)
        VALUES (${id}::uuid, ${user.id}::uuid, 'export', 'admin', ${approver.userId}::uuid,
                now() - interval '30 months', ${status}, ${at}, ${file}, now() - interval '30 months',
                now() - interval '30 months')`);

    const result = await timedSweep("retention", () => runRetention(SCOPE));

    const gone = [
      ["verifications", vPast],
      ["sessions", sPast],
      ["point_requests", rRejected],
      ["point_requests", rExpired],
      ["point_requests", rCancelled],
      ["points_expiry_warnings", wPast],
      ["phone_reveals", pPast],
      ["fraud_flags", fPast],
      ["applications", aPast.id],
      ["application_notes", aPast.noteId],
      ["password_resets", linkPast],
      ["account_recoveries", recPast],
      ["data_requests", dPast],
    ] as const;
    const stay = [
      ["verifications", vKept],
      ["sessions", sKept],
      ["sessions", sSignalsOld],
      ["point_requests", rRejectedKept],
      ["point_requests", rApprovedOld],
      ["points_expiry_warnings", wKept],
      ["phone_reveals", pKept],
      ["fraud_flags", fKept],
      ["fraud_flags", fOpen],
      ["applications", aKept.id],
      ["application_notes", aKept.noteId],
      ["applications", aPending.id],
      ["password_resets", linkKept],
      ["account_recoveries", recKept],
      ["data_requests", dKept],
      ["data_requests", dPending],
      ["data_requests", dFileLeft],
    ] as const;
    for (const [table, id] of gone)
      expect(await exists(table, id), `${table} ${id} removed`).toBe(false);
    for (const [table, id] of stay)
      expect(await exists(table, id), `${table} ${id} kept`).toBe(true);

    // Device signals: cleared on the session older than 90 days only; the session itself lives on.
    const signals = await db()
      .select({ id: sessions.id, ip: sessions.ipAddress, ua: sessions.userAgent })
      .from(sessions)
      .where(inArray(sessions.id, [sSignalsOld, sSignalsNew]));
    expect(signals.find((s) => s.id === sSignalsOld)).toMatchObject({ ip: null, ua: null });
    expect(signals.find((s) => s.id === sSignalsNew)).toMatchObject({
      ip: "203.0.113.4",
      ua: "UA",
    });

    // Each category counted; the run finished inside its budget.
    expect(result).toMatchObject({ budgetHit: 0 });
    for (const k of [
      "verifications",
      "sessions",
      "deviceSignals",
      "expiryWarnings",
      "revealLogs",
      "fraudFlags",
      "rejectedApplications",
      "recoveries",
      "resetLinks",
      "dataRequests",
    ] as const)
      expect(result[k], k).toBeGreaterThanOrEqual(1);
    expect(result.closedRequests).toBeGreaterThanOrEqual(3);

    // One audit row for the run: the job and its numbers, nothing else (no ids, no personal data).
    const [row] = await db()
      .select({ meta: auditLogs.meta, entity: auditLogs.entity, entityId: auditLogs.entityId })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "system.sweep"), eq(auditLogs.entity, "retention")))
      .orderBy(desc(auditLogs.at))
      .limit(1);
    expect(row?.entityId ?? null).toBeNull();
    expect(row?.meta).toMatchObject({ job: "retention", verifications: result.verifications });
    for (const [key, value] of Object.entries(row?.meta ?? {}))
      if (key !== "job") expect(typeof value, key).toBe("number");
  });
});

describe("[P2-13] retention purge: the ledger and the database guards", () => {
  it("never touches the ledger, receipts or rewards", async () => {
    const { m } = await member();
    await approvedVisit(m, { amountPence: 450, items: ["Latte"] });
    // Make the whole membership's history look ancient: nothing in the ledger has a retention period.
    const snapshot = async () => {
      const [l] = await db()
        .select({ n: sql<number>`count(*)::int`, sum: sql<number>`coalesce(sum(points), 0)::int` })
        .from(ledgerEntries);
      const [r] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(receipts);
      const [w] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(rewards);
      const ids = await db()
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.membershipId, m.id));
      return { l, r, w, ids: ids.map((i) => i.id).sort() };
    };
    const before = await snapshot();
    expect(before.ids.length).toBeGreaterThan(0);
    await runRetention(SCOPE);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses the worker a delete or a signal wipe the schedule doesn't allow yet", async () => {
    const { shop, user, m } = await member();
    const staffer = await makeUser();
    await makeStaff(shop.id, staffer.id);
    const worker = dbAs("system");
    const fresh = {
      verification: newId(),
      reveal: newId(),
      flag: newId(),
      warning: newId(),
      session: newId(),
    };
    await db().execute(sql`
      INSERT INTO verifications (id, identifier, value, expires_at)
      VALUES (${fresh.verification}::uuid, 'ml-fresh', 'x', now() - interval '1 hour')`);
    await db().execute(sql`
      INSERT INTO phone_reveals (id, shop_id, member_user_id, revealed_by)
      VALUES (${fresh.reveal}::uuid, ${shop.id}::uuid, ${user.id}::uuid, ${staffer.id}::uuid)`);
    await db().execute(sql`
      INSERT INTO fraud_flags (id, rule, entity, entity_id, status)
      VALUES (${fresh.flag}::uuid, 'award.same_device', 'receipt', ${newId()}::uuid, 'dismissed')`);
    await db().execute(sql`
      INSERT INTO points_expiry_warnings (id, membership_id, expires_at, days_before)
      VALUES (${fresh.warning}::uuid, ${m.id}::uuid, now() + interval '30 days', 30)`);
    await db().execute(sql`
      INSERT INTO sessions (id, token, user_id, expires_at, ip_address, user_agent)
      VALUES (${fresh.session}::uuid, ${newId()}, ${user.id}::uuid, now() + interval '7 days', '203.0.113.9', 'UA')`);
    const rejected = await insertRequest(m, "rejected", kept("24 months"));
    const application = await insertApplication("rejected", kept("12 months"));

    for (const [table, id] of [
      ["verifications", fresh.verification],
      ["phone_reveals", fresh.reveal],
      ["fraud_flags", fresh.flag],
      ["points_expiry_warnings", fresh.warning],
      ["point_requests", rejected],
      ["applications", application.id],
      ["application_notes", application.noteId],
    ] as const)
      expect(
        await pgCode(() =>
          worker.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE id = ${id}::uuid`),
        ),
        table,
      ).toBe(DENIED);

    expect(
      await pgCode(() =>
        worker.execute(
          sql`UPDATE sessions SET ip_address = NULL, user_agent = NULL WHERE id = ${fresh.session}::uuid`,
        ),
      ),
    ).toBe(DENIED);
    // Even on an old session, the worker may only clear the signals, never write them.
    await db().execute(
      sql`UPDATE sessions SET created_at = now() - interval '100 days' WHERE id = ${fresh.session}::uuid`,
    );
    expect(
      await pgCode(() =>
        worker.execute(
          sql`UPDATE sessions SET ip_address = '198.51.100.1' WHERE id = ${fresh.session}::uuid`,
        ),
      ),
    ).toBe(DENIED);
    // The web role has no way in at all.
    expect(
      await pgCode(() =>
        dbAs("app").execute(sql`DELETE FROM phone_reveals WHERE id = ${fresh.reveal}::uuid`),
      ),
    ).toBe(DENIED);
  });
});

describe("[P5-14] the device-signal clean-up runs through its definer (drizzle/0179)", () => {
  async function signalSession(createdAt: ReturnType<typeof past>): Promise<string> {
    const user = await makeUser({ password: null });
    const id = newId();
    await db().execute(sql`
      INSERT INTO sessions (id, token, user_id, expires_at, created_at, ip_address, user_agent)
      VALUES (${id}::uuid, ${newId()}, ${user.id}::uuid, now() + interval '30 days', ${createdAt}, '203.0.113.7', 'UA')`);
    return id;
  }
  const signalsOf = async (id: string) => {
    const [row] = await db()
      .select({ ip: sessions.ipAddress, ua: sessions.userAgent })
      .from(sessions)
      .where(eq(sessions.id, id));
    return row;
  };
  const clear = (role: "app" | "auth" | "system", limit: SQL) =>
    pgCode(() => dbAs(role).execute(sql`SELECT public.clear_session_signals(${limit})`));

  it("clears past 90 days only, without the worker's own rights on the two columns", async () => {
    const old = await signalSession(past("90 days"));
    const fresh = await signalSession(kept("90 days"));
    // What a later release takes away: the purge must not need it any more.
    const rights = sql.raw(
      "SELECT (ip_address, user_agent), UPDATE (ip_address, user_agent) ON sessions",
    );
    await db().execute(sql`REVOKE ${rights} FROM moz_worker`);
    try {
      expect(
        await pgCode(() => dbAs("system").execute(sql`SELECT ip_address FROM sessions LIMIT 1`)),
      ).toBe(DENIED);
      let cleared = 0;
      for (let n = 1; n > 0; cleared += n) n = await purgeBatch(SCOPE, "deviceSignals", 1_000);
      expect(cleared).toBeGreaterThanOrEqual(1);
    } finally {
      await db().execute(sql`GRANT ${rights} TO moz_worker`);
    }
    expect(await signalsOf(old)).toEqual({ ip: null, ua: null });
    expect(await signalsOf(fresh)).toEqual({ ip: "203.0.113.7", ua: "UA" });
  });

  it("takes at most the batch, oldest first, and refuses a limit outside 1..10000", async () => {
    const older = await signalSession(sql.raw("now() - interval '3000 days'"));
    const newer = await signalSession(sql.raw("now() - interval '2999 days'"));
    expect(await purgeBatch(SCOPE, "deviceSignals", 1)).toBe(1);
    expect(await signalsOf(older)).toEqual({ ip: null, ua: null });
    expect(await signalsOf(newer)).toEqual({ ip: "203.0.113.7", ua: "UA" });
    for (const limit of [sql`0`, sql`10001`, sql`NULL`])
      expect(await clear("system", limit)).toBe("22023");
  });

  it("answers the worker only", async () => {
    for (const role of ["app", "auth"] as const)
      expect(await clear(role, sql`1`), role).toBe(DENIED);
  });
});

describe("[P2-13] C-200 saved offers go 30 days after the offer ends", () => {
  it("removes a saved offer 30 days after its offer ended, was stopped or was removed; keeps the rest and the offers", async () => {
    const { shop, user } = await member();
    const day = 86_400_000;
    const at = (days: number) => new Date(Date.now() + days * day);
    // Natural end (ends_at), one day past and one day inside the 30 days; a live offer.
    const endedPast = await makeOffer(shop.id, { startsAt: at(-45), endsAt: at(-31) });
    const endedKept = await makeOffer(shop.id, { startsAt: at(-45), endsAt: at(-29) });
    const live = await makeOffer(shop.id);
    // Stopped early by the shop (ended_at) and removed by the platform (removed_at), both 31 days ago: their windows
    // ended only 10 days ago, so the earlier stop is what counts.
    const stopped = await makeOffer(shop.id, { startsAt: at(-40), endsAt: at(-10) });
    const removed = await makeOffer(shop.id, { startsAt: at(-40), endsAt: at(-10) });
    const stoppedKept = await makeOffer(shop.id, { startsAt: at(-40), endsAt: at(-10) });
    await db().execute(sql`
      UPDATE offers SET status = 'ended', ended_at = now() - interval '31 days' WHERE id = ${stopped}::uuid`);
    await db().execute(sql`
      UPDATE offers SET status = 'removed', removed_at = now() - interval '31 days', removed_reason = 'Test'
       WHERE id = ${removed}::uuid`);
    await db().execute(sql`
      UPDATE offers SET status = 'ended', ended_at = now() - interval '29 days' WHERE id = ${stoppedKept}::uuid`);
    const all = [endedPast, endedKept, live, stopped, removed, stoppedKept];
    await db()
      .insert(savedOffers)
      .values(all.map((offerId) => ({ userId: user.id, offerId })));

    // The worker can't remove one the schedule still keeps.
    expect(
      await pgCode(() =>
        dbAs("system").execute(
          sql`DELETE FROM saved_offers WHERE user_id = ${user.id}::uuid AND offer_id = ${endedKept}::uuid`,
        ),
      ),
    ).toBe(DENIED);

    const result = await runRetention(SCOPE);
    expect(result.savedOffers).toBeGreaterThanOrEqual(3);
    const left = await db()
      .select({ offerId: savedOffers.offerId })
      .from(savedOffers)
      .where(eq(savedOffers.userId, user.id));
    expect(left.map((r) => r.offerId).sort()).toEqual([endedKept, live, stoppedKept].sort());
    // The offers themselves are the shop's and stay.
    for (const id of all) expect(await exists("offers", id), id).toBe(true);
  });
});

describe("[P2-13] C-204 offer claims and private offers go 24 months after the offer ends", () => {
  /**
   * A private offer of the shop sent to the member, with its target, the member's answer and a claim with its
   * code (P3-06's tables), then moved into the past: `end` is its window's end, `stop` an End early or a removal.
   */
  async function claimedPrivateOffer(
    m: { id: string; shopId: string },
    end: Date,
    stop?: { kind: "ended" | "removed"; at: Date },
  ) {
    const offerId = await makeOffer(m.shopId, {
      audience: "private",
      bannerUploadId: null,
      startsAt: new Date(end.getTime() - 30 * DAY),
      endsAt: end,
    });
    await db()
      .insert(privateOfferTargets)
      .values({ offerId, shopId: m.shopId, membershipId: m.id });
    await db().insert(privateOffers).values({ offerId, membershipId: m.id, shopId: m.shopId });
    // The claim guard wants the customer's own live claim; this writes one as it was while the offer was live. The
    // count trigger stays off too: the stock count isn't under test, and its moz_rls update of offers meets KI-205
    // on a connection that has run the offers guard often (lane A's fix, P3-B close).
    const claimId = newId();
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE offer_claims DISABLE TRIGGER offer_claims_insert_guard`);
      await tx.execute(sql`ALTER TABLE offer_claims DISABLE TRIGGER offer_claims_count`);
      await tx
        .insert(offerClaims)
        .values({ id: claimId, offerId, shopId: m.shopId, membershipId: m.id, seq: 1 });
      await tx.execute(sql`ALTER TABLE offer_claims ENABLE TRIGGER offer_claims_count`);
      await tx.execute(sql`ALTER TABLE offer_claims ENABLE TRIGGER offer_claims_insert_guard`);
    });
    const codeId = newId();
    await db().execute(sql`
      INSERT INTO redemption_codes (id, shop_id, membership_id, offer_claim_id, code_hash, status, created_at,
                                    expires_at)
      VALUES (${codeId}::uuid, ${m.shopId}::uuid, ${m.id}::uuid, ${claimId}::uuid,
              ${randomBytes(32).toString("hex")}, 'live', now() - interval '1 hour', now() + interval '1 day')`);
    if (stop?.kind === "ended")
      await db().execute(sql`
        UPDATE offers SET status = 'ended', ended_at = ${stop.at.toISOString()}::timestamptz
         WHERE id = ${offerId}::uuid`);
    if (stop?.kind === "removed")
      await db().execute(sql`
        UPDATE offers SET status = 'removed', removed_at = ${stop.at.toISOString()}::timestamptz,
                          removed_reason = 'Test' WHERE id = ${offerId}::uuid`);
    return { offerId, claimId, codeId };
  }

  it("removes claims (with their codes), answers and targets 24 months after the offer ended, was stopped or was removed; keeps the rest", async () => {
    const { m } = await member();
    // 24 months back (as Postgres counts them, UTC), then one day beyond the period (due) or one day inside it.
    const back = new Date();
    back.setUTCMonth(back.getUTCMonth() - 24);
    const due = new Date(back.getTime() - DAY);
    const inside = new Date(back.getTime() + DAY);
    const ended = await claimedPrivateOffer(m, due);
    const endedKept = await claimedPrivateOffer(m, inside);
    // Stopped early or removed 24 months + 1 day ago, though their windows ended 20 days later: the earlier counts.
    const window = new Date(back.getTime() + 20 * DAY);
    const stopped = await claimedPrivateOffer(m, window, { kind: "ended", at: due });
    const removed = await claimedPrivateOffer(m, window, { kind: "removed", at: due });
    const stoppedKept = await claimedPrivateOffer(m, window, { kind: "ended", at: inside });
    const live = await claimedPrivateOffer(m, new Date(Date.now() + 5 * DAY));
    const all = [ended, endedKept, stopped, removed, stoppedKept, live];

    // The worker can't remove what the schedule still keeps.
    for (const statement of [
      sql`DELETE FROM offer_claims WHERE id = ${endedKept.claimId}::uuid`,
      sql`DELETE FROM private_offers WHERE offer_id = ${endedKept.offerId}::uuid`,
      sql`DELETE FROM private_offer_targets WHERE offer_id = ${stoppedKept.offerId}::uuid`,
      sql`DELETE FROM offer_claims WHERE id = ${live.claimId}::uuid`,
    ])
      expect(await pgCode(() => dbAs("system").execute(statement))).toBe(DENIED);

    const result = await runRetention(SCOPE);
    expect(result.offerClaims).toBeGreaterThanOrEqual(3);
    expect(result.privateOffers).toBeGreaterThanOrEqual(3);
    expect(result.privateOfferTargets).toBeGreaterThanOrEqual(3);
    const keptOffers = [endedKept, stoppedKept, live];
    const goneOffers = [ended, stopped, removed];
    for (const o of keptOffers) {
      expect(await exists("offer_claims", o.claimId), o.offerId).toBe(true);
      expect(await exists("redemption_codes", o.codeId), o.offerId).toBe(true);
    }
    for (const o of goneOffers) {
      expect(await exists("offer_claims", o.claimId), o.offerId).toBe(false);
      // The claim's code goes with it (foreign key cascade).
      expect(await exists("redemption_codes", o.codeId), o.offerId).toBe(false);
    }
    const answers = await db()
      .select({ offerId: privateOffers.offerId })
      .from(privateOffers)
      .where(eq(privateOffers.membershipId, m.id));
    expect(answers.map((r) => r.offerId).sort()).toEqual(keptOffers.map((o) => o.offerId).sort());
    const targets = await db()
      .select({ offerId: privateOfferTargets.offerId })
      .from(privateOfferTargets)
      .where(eq(privateOfferTargets.membershipId, m.id));
    expect(targets.map((r) => r.offerId).sort()).toEqual(keptOffers.map((o) => o.offerId).sort());
    // The offers themselves are the shop's and stay.
    for (const o of all) expect(await exists("offers", o.offerId), o.offerId).toBe(true);
  });
});

describe("[P3-01] private feedback goes after 24 months", () => {
  it("removes feedback past 24 months, whatever its rating; the worker can't remove it sooner", async () => {
    const { m } = await member();
    const row = async (stars: number, at: ReturnType<typeof past>): Promise<string> => {
      const id = newId();
      await db().insert(feedback).values({
        id,
        shopId: m.shopId,
        membershipId: m.id,
        stars,
        note: "Good tea.",
        idempotencyKey: newId(),
      });
      await db().execute(sql`UPDATE feedback SET created_at = ${at} WHERE id = ${id}::uuid`);
      return id;
    };
    const gone = [await row(1, past("24 months")), await row(5, past("24 months"))];
    const stays = [await row(1, kept("24 months")), await row(5, sql.raw("now()"))];
    for (const id of stays)
      expect(
        await pgCode(() =>
          dbAs("system").execute(sql`DELETE FROM feedback WHERE id = ${id}::uuid`),
        ),
      ).toBe(DENIED);

    const result = await runRetention(SCOPE);
    expect(result.feedback).toBeGreaterThanOrEqual(2);
    for (const id of gone) expect(await exists("feedback", id)).toBe(false);
    for (const id of stays) expect(await exists("feedback", id)).toBe(true);
  });
});

describe("[P3-03] a reply goes with its feedback (P3-A close)", () => {
  it("[P3-03] the feedback rule, as the worker, takes a 25-month-old reply with its feedback; a 23-month one stays", async () => {
    const { m } = await member();
    const staff = await makeUser();
    await makeStaff(m.shopId, staff.id, "owner");
    const withReply = async (at: ReturnType<typeof past>): Promise<string> => {
      const id = newId();
      await db().insert(feedback).values({
        id,
        shopId: m.shopId,
        membershipId: m.id,
        stars: 2,
        note: "Slow service.",
        idempotencyKey: newId(),
      });
      await db().execute(sql`UPDATE feedback SET created_at = ${at} WHERE id = ${id}::uuid`);
      await db().insert(feedbackReplies).values({
        feedbackId: id,
        shopId: m.shopId,
        body: "Sorry, we'll do better.",
        repliedBy: staff.id,
      });
      await db().execute(
        sql`UPDATE feedback_replies SET created_at = ${at} WHERE feedback_id = ${id}::uuid`,
      );
      return id;
    };
    const old = await withReply(sql.raw("now() - interval '25 months'"));
    const young = await withReply(sql.raw("now() - interval '23 months'"));
    const replies = async (id: string) =>
      db().$count(feedbackReplies, eq(feedbackReplies.feedbackId, id));

    const result = await runRetention(SCOPE);
    expect(result.feedback).toBeGreaterThanOrEqual(1);
    expect([await exists("feedback", old), await replies(old)]).toEqual([false, 0]);
    expect([await exists("feedback", young), await replies(young)]).toEqual([true, 1]);
  });
});

describe("[P2-13] C-103 fraud flag closing time", () => {
  it("is kept by the trigger: set when a flag leaves open, unchanged after, cleared on reopening", async () => {
    const id = newId();
    await db().execute(sql`
      INSERT INTO fraud_flags (id, rule, entity, entity_id, status, closed_at)
      VALUES (${id}::uuid, 'award.same_device', 'receipt', ${newId()}::uuid, 'open', now() - interval '5 years')`);
    const closedAt = async () =>
      (
        await db().select({ c: fraudFlags.closedAt }).from(fraudFlags).where(eq(fraudFlags.id, id))
      )[0]?.c ?? null;
    expect(await closedAt()).toBeNull();
    await db().update(fraudFlags).set({ status: "dismissed" }).where(eq(fraudFlags.id, id));
    const first = await closedAt();
    expect(first).not.toBeNull();
    expect(Math.abs((first?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    await db()
      .update(fraudFlags)
      .set({ details: { note: 1 }, closedAt: new Date(0) })
      .where(eq(fraudFlags.id, id));
    expect(await closedAt()).toEqual(first);
    await db().update(fraudFlags).set({ status: "open" }).where(eq(fraudFlags.id, id));
    expect(await closedAt()).toBeNull();
  });
});

describe("[P2-13] data request finishing time (P2-C close, security review 1)", () => {
  it("is stamped by the guard when a request leaves pending, so a backdated time can't make it purgeable at once", async () => {
    const user = await makeUser();
    const approver = await makeUser();
    await makeAdmin(approver.id, "support");
    const id = newId();
    await db().execute(sql`
      INSERT INTO data_requests (id, user_id, kind, source, requested_by, status)
      VALUES (${id}::uuid, ${user.id}::uuid, 'export', 'admin', ${approver.id}::uuid, 'pending')`);
    const finishedAt = async () =>
      (
        await db().execute<{ f: Date | string | null }>(
          sql`SELECT finished_at AS f FROM data_requests WHERE id = ${id}::uuid`,
        )
      )[0]?.f ?? null;
    // As the worker: finished with a time 30 months back.
    await dbAs("system").execute(sql`
      UPDATE data_requests SET status = 'failed', failure = 'test', finished_at = now() - interval '30 months'
       WHERE id = ${id}::uuid`);
    const stamped = await finishedAt();
    expect(stamped).not.toBeNull();
    expect(Math.abs(new Date(stamped ?? 0).getTime() - Date.now())).toBeLessThan(60_000);
    // And it stays fixed afterwards.
    expect(
      await pgCode(() =>
        dbAs("system").execute(
          sql`UPDATE data_requests SET finished_at = now() - interval '30 months' WHERE id = ${id}::uuid`,
        ),
      ),
    ).toBe(DENIED);
    await runRetention(SCOPE);
    const left = await db().execute(sql`SELECT 1 FROM data_requests WHERE id = ${id}::uuid`);
    expect(left).toHaveLength(1);
  });
});

describe("[P2-13] C-90 notifications go by whole months", () => {
  it("drops months whose end is on or before the floor, never a later month or a DEFAULT partition", async () => {
    const floor = sql.raw(`date_trunc('month', (now() AT TIME ZONE 'UTC') - interval '12 months')`);
    const [b] = await db().execute<{
      old: string;
      edge: string;
      old_from: string;
      edge_from: string;
      edge_to: string;
    }>(sql`
      SELECT 'notifications_t' || to_char(${floor} - interval '1 month', 'YYYYMM') AS old,
             'notifications_t' || to_char(${floor}, 'YYYYMM') AS edge,
             to_char(${floor} - interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00' AS old_from,
             to_char(${floor}, 'YYYY-MM-DD') || ' 00:00:00+00' AS edge_from,
             to_char(${floor} + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00' AS edge_to`);
    if (!b) throw new Error("no bounds");
    const { user } = await member();
    const oldPart = sql.identifier(b.old);
    const edgePart = sql.identifier(b.edge);
    await db().execute(sql`
      CREATE TABLE ${oldPart} PARTITION OF notifications
        FOR VALUES FROM (${sql.raw(`'${b.old_from}'`)}) TO (${sql.raw(`'${b.edge_from}'`)})`);
    await db().execute(sql`
      CREATE TABLE ${edgePart} PARTITION OF notifications
        FOR VALUES FROM (${sql.raw(`'${b.edge_from}'`)}) TO (${sql.raw(`'${b.edge_to}'`)})`);
    await db().execute(sql`CREATE TABLE notifications_tdefault PARTITION OF notifications DEFAULT`);
    try {
      for (const p of [oldPart, edgePart, sql.identifier("notifications_tdefault")])
        await db().execute(sql`ALTER TABLE ${p} OWNER TO moz_partitions`);
      const oldRow = newId();
      const edgeRow = newId();
      await db().execute(sql`
        INSERT INTO notifications (id, user_id, type, category, payload, created_at) VALUES
          (${oldRow}::uuid, ${user.id}::uuid, 'test_notice', 'transactional', '{}'::jsonb, ${b.old_from}::timestamptz + interval '3 days'),
          (${edgeRow}::uuid, ${user.id}::uuid, 'test_notice', 'transactional', '{}'::jsonb, ${b.edge_from}::timestamptz + interval '3 days')`);

      // Only the worker may run it, and only with a bounded count.
      expect(
        await pgCode(() =>
          dbAs("app").execute(sql`SELECT public.drop_expired_notifications_partitions(1)`),
        ),
      ).toBe(DENIED);
      await expect(dropExpiredNotificationPartitions(SCOPE, 0)).rejects.toThrow();
      await expect(dropExpiredNotificationPartitions(SCOPE, 25)).rejects.toThrow();

      const result = await runRetention(SCOPE);
      expect(result.notificationMonths).toBeGreaterThanOrEqual(1);
      const parts = await db().execute<{ name: string }>(sql`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
         WHERE i.inhparent = 'public.notifications'::regclass`);
      const names = [...parts].map((p) => p.name);
      expect(names).not.toContain(b.old);
      expect(names).toContain(b.edge);
      expect(names).toContain("notifications_tdefault");
      const left = await db().execute<{ id: string }>(
        sql`SELECT id FROM notifications WHERE id IN (${oldRow}::uuid, ${edgeRow}::uuid)`,
      );
      expect([...left].map((r) => r.id)).toEqual([edgeRow]);
    } finally {
      await db().execute(sql`DROP TABLE IF EXISTS notifications_tdefault`);
      await db().execute(sql`DROP TABLE IF EXISTS ${edgePart}`);
      await db().execute(sql`DROP TABLE IF EXISTS ${oldPart}`);
    }
  });
});

describe("[P2-13] step F2: audit_logs go by whole months past 2 years", () => {
  it("drops months whose end is on or before the floor, never a later month or a DEFAULT partition", async () => {
    const floor = sql.raw(`date_trunc('month', (now() AT TIME ZONE 'UTC') - interval '24 months')`);
    const [b] = await db().execute<{
      old: string;
      edge: string;
      old_from: string;
      edge_from: string;
      edge_to: string;
    }>(sql`
      SELECT 'audit_logs_t' || to_char(${floor} - interval '1 month', 'YYYYMM') AS old,
             'audit_logs_t' || to_char(${floor}, 'YYYYMM') AS edge,
             to_char(${floor} - interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00' AS old_from,
             to_char(${floor}, 'YYYY-MM-DD') || ' 00:00:00+00' AS edge_from,
             to_char(${floor} + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00' AS edge_to`);
    if (!b) throw new Error("no bounds");
    const oldPart = sql.identifier(b.old);
    const edgePart = sql.identifier(b.edge);
    await db().execute(sql`
      CREATE TABLE ${oldPart} PARTITION OF audit_logs
        FOR VALUES FROM (${sql.raw(`'${b.old_from}'`)}) TO (${sql.raw(`'${b.edge_from}'`)})`);
    await db().execute(sql`
      CREATE TABLE ${edgePart} PARTITION OF audit_logs
        FOR VALUES FROM (${sql.raw(`'${b.edge_from}'`)}) TO (${sql.raw(`'${b.edge_to}'`)})`);
    await db().execute(sql`CREATE TABLE audit_logs_tdefault PARTITION OF audit_logs DEFAULT`);
    try {
      for (const p of [oldPart, edgePart, sql.identifier("audit_logs_tdefault")])
        await db().execute(sql`ALTER TABLE ${p} OWNER TO moz_partitions`);
      const oldRow = newId();
      const edgeRow = newId();
      await db().execute(sql`
        INSERT INTO audit_logs (id, actor_role, action, entity, at) VALUES
          (${oldRow}::uuid, 'system', 'test.old_month', 'test', ${b.old_from}::timestamptz + interval '3 days'),
          (${edgeRow}::uuid, 'system', 'test.edge_month', 'test', ${b.edge_from}::timestamptz + interval '3 days')`);
      // P5-07 (C-300): a month goes only once the hourly export has passed its end with its row count. One batch
      // standing for the old month's export (its last hour, the row counted), past the triggers as the owner; the
      // export itself is tested in audit-export.test.ts.
      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`
          INSERT INTO audit_export_batches
            (seq, chain_id, from_at, to_at, row_count, prev_hash, last_hash, object_key, object_sha256)
          VALUES (1, ${newId()}::uuid, ${b.edge_from}::timestamptz - interval '1 hour', ${b.edge_from}::timestamptz,
                  1, ${"0".repeat(64)}, ${"1".repeat(64)}, ${`retention-test-${newId()}`}, ${"2".repeat(64)})`);
      });

      // Only the worker may run it, and only with a bounded count.
      expect(
        await pgCode(() =>
          dbAs("app").execute(sql`SELECT public.drop_expired_audit_partitions(1)`),
        ),
      ).toBe(DENIED);
      await expect(dropExpiredAuditPartitions(SCOPE, 0)).rejects.toThrow();
      await expect(dropExpiredAuditPartitions(SCOPE, 25)).rejects.toThrow();

      const result = await runRetention(SCOPE);
      expect(result.auditMonths).toBeGreaterThanOrEqual(1);
      const parts = await db().execute<{ name: string }>(sql`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
         WHERE i.inhparent = 'public.audit_logs'::regclass`);
      const names = [...parts].map((p) => p.name);
      expect(names).not.toContain(b.old);
      expect(names).toContain(b.edge);
      expect(names).toContain("audit_logs_tdefault");
      // This month and the months ahead are never touched.
      expect(await partitionMonthsAhead(SCOPE, "audit_logs")).toBeGreaterThanOrEqual(2);
      const left = await db().execute<{ id: string }>(
        sql`SELECT id FROM audit_logs WHERE id IN (${oldRow}::uuid, ${edgeRow}::uuid)`,
      );
      expect([...left].map((r) => r.id)).toEqual([edgeRow]);
    } finally {
      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`TRUNCATE audit_export_batches`);
      });
      await db().execute(sql`DROP TABLE IF EXISTS audit_logs_tdefault`);
      await db().execute(sql`DROP TABLE IF EXISTS ${edgePart}`);
      await db().execute(sql`DROP TABLE IF EXISTS ${oldPart}`);
    }
  });
});

describe("[P2-13] retention purge: an interrupted run resumes", () => {
  it("stops at its budget with work left, and the next run finishes it", async () => {
    await runRetention(SCOPE); // Nothing else past its period is left in this database.
    const ids = [newId(), newId(), newId()];
    for (const id of ids)
      await db().execute(sql`
        INSERT INTO verifications (id, identifier, value, expires_at)
        VALUES (${id}::uuid, ${`ml-${id}`}, 'x', now() - interval '3 days')`);
    let tick = 0;
    const first = await runRetention(SCOPE, { batch: 1, budgetMs: 2, clock: () => tick++ });
    expect(first).toMatchObject({ verifications: 1, budgetHit: 1, sessions: 0 });
    const left = async () =>
      [
        ...(await db().execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM verifications WHERE id IN ${sql.raw(`('${ids.join("','")}')`)}`,
        )),
      ][0]?.n;
    expect(await left()).toBe(2);
    const second = await runRetention(SCOPE);
    expect(second).toMatchObject({ verifications: 2, budgetHit: 0 });
    expect(await left()).toBe(0);
  });

  it("can stop at any point of a run and still reports what it did", async () => {
    // A clock that ticks once per check: a budget of k checks stops right before the (k+1)th step.
    let ticks = 0;
    const whole = await runRetention(SCOPE, {
      clock: () => ticks++,
      budgetMs: Number.MAX_SAFE_INTEGER,
    });
    expect(whole.budgetHit).toBe(0);
    const steps = ticks - 1;
    for (let k = 1; k <= steps; k++) {
      let tick = 0;
      const r = await runRetention(SCOPE, { clock: () => tick++, budgetMs: k });
      expect(r.budgetHit, `budget ${String(k)}`).toBe(1);
    }
  });
});

describe("[P2-13] inactive accounts: the scan keeps its place between runs (P2-C close M4)", () => {
  it("a run that stops part-way through the flag phase is carried on by the next, reaching accounts beyond it", async () => {
    await db().execute(sql`DELETE FROM job_cursors`);
    // Three stale accounts at the very front of the scan: two that are never flagged (no customer profile), then a
    // customer who is due.
    const front = [await makeUser(), await makeUser()];
    const { user: due } = await member();
    for (const [i, u] of [...front, due].entries())
      await db().execute(
        sql`UPDATE users SET last_sign_in_at = now() - make_interval(years => ${300 - i}) WHERE id = ${u.id}::uuid`,
      );
    const flaggedAt = async () =>
      (await db().select({ f: users.inactiveFlaggedAt }).from(users).where(eq(users.id, due.id)))[0]
        ?.f ?? null;
    /** A budget of exactly one page. */
    const onePage = () => {
      let used = false;
      return () => {
        if (used) return false;
        used = true;
        return true;
      };
    };
    expect(await flagInactiveAccounts(SCOPE, { batch: 1, inBudget: onePage() })).toBe(0);
    expect(await flaggedAt()).toBeNull();
    expect(await flagInactiveAccounts(SCOPE, { batch: 1, inBudget: onePage() })).toBe(0);
    expect(await flaggedAt()).toBeNull();
    // Restarting from the first account every run (the old scan) would never get here.
    expect(await flagInactiveAccounts(SCOPE, { batch: 1, inBudget: onePage() })).toBe(1);
    expect(await flaggedAt()).not.toBeNull();
  });

  it("a whole run gets round from a saved place: accounts before it are reached too", async () => {
    const { user: early } = await member();
    const { user: late } = await member();
    await db().execute(
      sql`UPDATE users SET last_sign_in_at = now() - interval '280 years' WHERE id = ${early.id}::uuid`,
    );
    await db().execute(
      sql`UPDATE users SET last_sign_in_at = now() - interval '30 months' WHERE id = ${late.id}::uuid`,
    );
    // The last run stopped just past `early`.
    await db().execute(sql`
      INSERT INTO job_cursors (name, after_at, after_id)
      VALUES ('retention:inactive-scan', now() - interval '279 years', ${newId()}::uuid)
      ON CONFLICT (name) DO UPDATE SET after_at = EXCLUDED.after_at, after_id = EXCLUDED.after_id`);
    await runRetention(SCOPE);
    const flagged = await db()
      .select({ id: users.id, f: users.inactiveFlaggedAt })
      .from(users)
      .where(inArray(users.id, [early.id, late.id]));
    expect(flagged.every((r) => r.f !== null)).toBe(true);
    const [cursor] = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM job_cursors WHERE after_at IS NOT NULL`,
    );
    expect(cursor?.n).toBe(0);
  });
});

describe("[P2-13] inactive accounts: flagged for review at 24 months, never deleted", () => {
  it("flags customers with no sign-in and no visit for 24 months; a sign-in or a visit clears the flag", async () => {
    const backdate = (
      id: string,
      created: ReturnType<typeof past>,
      lastSignIn: ReturnType<typeof past> | null,
    ) =>
      db().execute(
        sql`UPDATE users SET created_at = ${created}, last_sign_in_at = ${lastSignIn} WHERE id = ${id}::uuid`,
      );
    const { user: idle } = await member();
    await backdate(idle.id, past("30 months"), past("24 months"));
    const { user: recent } = await member();
    await backdate(recent.id, past("30 months"), kept("24 months"));
    const { user: visitor, m: visitorM } = await member();
    await backdate(visitor.id, past("30 months"), past("24 months"));
    await approvedVisit(visitorM, { amountPence: 300, items: ["Tea"] });
    const { user: staffer, shop } = await member();
    await makeStaff(shop.id, staffer.id);
    await backdate(staffer.id, past("30 months"), null);
    const { user: returning } = await member();
    await backdate(returning.id, past("30 months"), null);

    await runRetention(SCOPE);
    const flags = async () =>
      Object.fromEntries(
        (
          await db()
            .select({ id: users.id, flagged: users.inactiveFlaggedAt })
            .from(users)
            .where(inArray(users.id, [idle.id, recent.id, visitor.id, staffer.id, returning.id]))
        ).map((r) => [r.id, r.flagged !== null]),
      );
    expect(await flags()).toEqual({
      [idle.id]: true,
      [recent.id]: false,
      [visitor.id]: false,
      [staffer.id]: false,
      [returning.id]: true,
    });

    // A sign-in (any new session) clears the flag at once and records the time.
    await db().execute(sql`
      INSERT INTO sessions (id, token, user_id, expires_at) VALUES
        (${newId()}::uuid, ${newId()}, ${returning.id}::uuid, now() + interval '7 days')`);
    const [back] = await db()
      .select({ flagged: users.inactiveFlaggedAt, last: users.lastSignInAt })
      .from(users)
      .where(eq(users.id, returning.id));
    expect(back?.flagged).toBeNull();
    expect(Math.abs((back?.last?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);

    // Activity after the flag (a visit) clears it at the next run; the account itself is never removed.
    const [idleM] = await db().execute<{ id: string; shop_id: string }>(
      sql`SELECT id, shop_id FROM memberships WHERE user_id = ${idle.id}::uuid`,
    );
    if (!idleM) throw new Error("no membership");
    await approvedVisit(
      { id: idleM.id, userId: idle.id, shopId: idleM.shop_id },
      { amountPence: 300, items: ["Tea"] },
    );
    const run = await runRetention(SCOPE);
    expect(run.inactiveCleared).toBeGreaterThanOrEqual(1);
    expect((await flags())[idle.id]).toBe(false);
    expect(await exists("users", idle.id)).toBe(true);
  });
});

describe("[P4-09] platform broadcasts go 24 months after the banner's last day", () => {
  it("[P4-09] purges a broadcast and its deliveries past 24 months after show_until; a younger one stays", async () => {
    const shop = await makeShop({ status: "active" });
    const seed = async (until: SQL) => {
      const id = newId();
      await db().execute(sql`
        INSERT INTO broadcasts (id, title, body, send_at, show_until, status, sent_at)
        VALUES (${id}::uuid, 'Notice', 'Body', ${until} - interval '7 days', ${until}, 'sent', ${until} - interval '7 days')`);
      await db().execute(
        sql`INSERT INTO broadcast_shops (broadcast_id, shop_id) VALUES (${id}::uuid, ${shop.id}::uuid)`,
      );
      return id;
    };
    const deliveries = async (id: string) =>
      [
        ...(await db().execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM broadcast_shops WHERE broadcast_id = ${id}::uuid`,
        )),
      ][0]?.n ?? 0;
    const old = await seed(past("24 months"));
    const young = await seed(kept("24 months"));

    const result = await runRetention(SCOPE);
    expect(result.broadcastShops + result.broadcasts).toBeGreaterThanOrEqual(2);
    expect([await exists("broadcasts", old), await deliveries(old)]).toEqual([false, 0]);
    expect([await exists("broadcasts", young), await deliveries(young)]).toEqual([true, 1]);
  });
});
