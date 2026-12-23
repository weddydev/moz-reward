import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type ReviewChip, reviewText } from "@/lib/feedback";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  contentSettings,
  feedback,
  ledgerEntries,
  memberships,
  offerClaims,
  outbox,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { bumpContentSetting, readSetting } from "@/server/services/content-settings";
import { sendFeedback } from "@/server/services/feedback";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-01: private feedback (PRODUCT §7, COMPLIANCE §1). */
async function member(shopId: string) {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  const m = await makeMembership(u.id, shopId);
  return { membershipId: m.id, scope: mintCustomerScope({ userId: u.id }) };
}

const input = (shopId: string, over: Partial<Parameters<typeof sendFeedback>[1]> = {}) => ({
  shopId,
  stars: 4,
  chips: ["friendly-staff"],
  note: "Lovely visit",
  receiptId: null,
  aiUsed: false,
  idempotencyKey: newId(),
  ...over,
});

const rows = (shopId: string) => db().select().from(feedback).where(eq(feedback.shopId, shopId));

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  throw new Error("expected an AppError");
}

describe("[P3-01] private feedback", () => {
  it("[P3-01] is stored once per key, also when two sends race", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    const body = input(shop.id);
    const send = () => transaction(m.scope, (tx) => sendFeedback(m.scope, body, tx));
    await Promise.all([send(), send()]);
    await send();
    const stored = await rows(shop.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      membershipId: m.membershipId,
      stars: 4,
      chips: [{ id: "friendly-staff", label: "Friendly staff" }],
      note: "Lovely visit",
    });
  });

  it("[P3-01] keeps emoji, right-to-left text and markup as plain text; an empty note is null", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    const note = "☕️ שלום <script>alert(1)</script>";
    await transaction(m.scope, (tx) => sendFeedback(m.scope, input(shop.id, { note }), tx));
    await transaction(m.scope, (tx) => sendFeedback(m.scope, input(shop.id, { note: "  " }), tx));
    expect((await rows(shop.id)).map((r) => r.note).sort()).toEqual([note, null].sort());
  });

  it("[P3-01] refuses a non-member, a member who left and another shop's member; nothing is stored", async () => {
    const [shop, other] = await Promise.all([
      makeShop({ status: "active" }),
      makeShop({ status: "active" }),
    ]);
    const elsewhere = await member(other.id);
    const left = await member(shop.id);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, left.membershipId));
    for (const m of [elsewhere, left])
      expect(
        await code(() => transaction(m.scope, (tx) => sendFeedback(m.scope, input(shop.id), tx))),
      ).toBe("FORBIDDEN");
    expect(await rows(shop.id)).toHaveLength(0);
  });

  it("[P3-01] refuses a suspended shop and a receipt that isn't the member's", async () => {
    const closed = await makeShop({ status: "suspended" });
    const a = await member(closed.id);
    expect(
      await code(() => transaction(a.scope, (tx) => sendFeedback(a.scope, input(closed.id), tx))),
    ).toBe("FORBIDDEN");
    const shop = await makeShop({ status: "active" });
    const b = await member(shop.id);
    expect(
      await code(() =>
        transaction(b.scope, (tx) =>
          sendFeedback(b.scope, input(shop.id, { receiptId: newId() }), tx),
        ),
      ),
    ).toBe("FORBIDDEN");
  });

  it("[P3-01] a rating earns nothing (no ledger or claim row), and 1 star queues the same job as 5", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    const count = async () => Promise.all([db().$count(ledgerEntries), db().$count(offerClaims)]);
    const before = await count();
    const jobs = [];
    for (const stars of [1, 5]) {
      const seen = new Set((await db().select({ id: outbox.id }).from(outbox)).map((r) => r.id));
      const body = input(shop.id, { stars });
      const send = () => transaction(m.scope, (tx) => sendFeedback(m.scope, body, tx));
      await send();
      await send(); // a retry queues nothing
      const [stored] = await db()
        .select({ id: feedback.id })
        .from(feedback)
        .where(eq(feedback.idempotencyKey, body.idempotencyKey));
      const added = (await db().select().from(outbox)).filter((r) => !seen.has(r.id));
      jobs.push(
        added.map((r) => ({
          job: `${r.queue}:${r.jobName}`,
          payload: JSON.stringify(r.payload).replace(stored?.id ?? "none", "<feedback>"),
          by: r.scopeUserId,
        })),
      );
    }
    expect(jobs[0]).toEqual([
      {
        job: "notifications:feedback-received",
        payload: '{"v":1,"data":{"feedbackId":"<feedback>"}}',
        by: m.scope.userId,
      },
      {
        // The live hint names nobody and no rating, so it is the same for 1 and 5 stars.
        job: "notifications:publish",
        // As jsonb writes it back: shorter keys first.
        payload: JSON.stringify({
          v: 1,
          data: {
            event: { data: {}, type: "notification" },
            targets: [
              { id: shop.id, kind: "shop" },
              { id: m.scope.userId, kind: "user" },
            ],
          },
        }),
        by: m.scope.userId,
      },
    ]);
    expect(jobs[1]).toEqual(jobs[0]);
    expect(await count()).toEqual(before);
  });

  it("[P3-01] no shop role can change or delete feedback", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    await transaction(m.scope, (tx) => sendFeedback(m.scope, input(shop.id), tx));
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "owner");
    const owner = mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
    for (const q of [sql`UPDATE feedback SET stars = 5`, sql`DELETE FROM feedback`])
      await expect(withScope(owner, (tx) => tx.execute(q))).rejects.toThrow();
    expect(await rows(shop.id)).toHaveLength(1);
  });
});

describe("[P4-09] chips from the review_chips setting (MUST 6)", () => {
  const KEY = "review_chips";
  async function storeChips(value: ReviewChip[]): Promise<void> {
    await db()
      .insert(contentSettings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: contentSettings.key, set: { value } });
    await bumpContentSetting(KEY);
  }
  afterEach(async () => {
    await db().delete(contentSettings).where(eq(contentSettings.key, KEY));
    await bumpContentSetting(KEY);
  });

  it("[P4-09] a retired or unknown chip id at send is dropped; active chips are stored with their labels", async () => {
    await storeChips([
      { id: "comfy-sofas", label: "Comfy sofas" },
      { id: "friendly-staff", label: "Friendly staff", retired: true },
      { id: "friendly-team", label: "Friendly team" },
    ]);
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    await transaction(m.scope, (tx) =>
      sendFeedback(
        m.scope,
        input(shop.id, { chips: ["friendly-team", "friendly-staff", "not-a-chip", "comfy-sofas"] }),
        tx,
      ),
    );
    const [row] = await rows(shop.id);
    expect(row?.chips).toEqual([
      { id: "comfy-sofas", label: "Comfy sofas" },
      { id: "friendly-team", label: "Friendly team" },
    ]);
  });

  it("[P4-09] feedback sent with a chip later retired or relabelled keeps its original label in the row and the review text", async () => {
    await storeChips([
      { id: "great-coffee", label: "Great coffee" },
      { id: "long-wait", label: "Long wait" },
    ]);
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    await transaction(m.scope, (tx) =>
      sendFeedback(m.scope, input(shop.id, { chips: ["great-coffee", "long-wait"], note: "" }), tx),
    );
    // The admin relabels "Great coffee" (retire + mint) and removes "Long wait" (retire).
    await storeChips([
      { id: "lovely-coffee", label: "Lovely coffee" },
      { id: "great-coffee", label: "Great coffee", retired: true },
      { id: "long-wait", label: "Long wait", retired: true },
    ]);
    const [row] = await rows(shop.id);
    expect(row?.chips).toEqual([
      { id: "great-coffee", label: "Great coffee" },
      { id: "long-wait", label: "Long wait" },
    ]);
    const live = await readSetting(KEY);
    expect(reviewText(live, "", ["great-coffee", "long-wait"])).toBe("Great coffee, Long wait");
  });
});
