import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { shopStaff } from "@/server/db/schema";
import { emailSamples } from "@/server/emails/samples";
import { sendTemplate } from "@/server/emails/send";
import { env } from "@/server/env";
import { createEmailSender, emailProvider } from "@/server/integrations/email";
import { deliverNotificationEmail } from "@/server/jobs/notification-email";
import { notify } from "@/server/notifications/notify";
import { readEmailCounts } from "@/server/ops/usage";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { mailableEmail, testEmail } from "../fixtures/auth";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

const APP = env().APP_URL;
const samples = emailSamples(APP);
const counterKey = (now = new Date()) => `${env().REDIS_KEY_PREFIX}usage:email:${londonDay(now)}`;
const setSentToday = (n: number) => limiterRedis().set(counterKey(), String(n), "EX", 3_600);

const realFetch = globalThis.fetch;
beforeEach(async () => {
  await limiterRedis().del(counterKey());
});
afterEach(() => {
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await limiterRedis().del(counterKey());
});

describe("[P2-11] a registry template through the real budget counter (redis-queue) to Mailpit", () => {
  it("at 359 sent today a deferrable mail goes; from 360 it is deferred to 00:00 UK; never dropped", async () => {
    const to = testEmail("budget-defer");
    await setSentToday(359);
    expect(
      (await sendTemplate("application-received", to, samples["application-received"])).status,
    ).toBe("sent");
    const mail = await latestEmailTo(to);
    expect(mail.subject).toBe("We've received your Moz Rewards application");
    expect(mail.html).toContain("Thanks, we&#x27;ve got your application");
    expect(mail.text).toContain("Hi Priya,");
    await setSentToday(360);
    const out = await sendTemplate("application-received", to, samples["application-received"]);
    expect(out.status).toBe("deferred");
    expect(await countEmailsTo(to)).toBe(1);
  });

  it("from 320 a plan reminder is dropped; sign-in links still go past the cap", async () => {
    const to = testEmail("budget-drop");
    await setSentToday(320);
    expect((await sendTemplate("plan-reminder", to, samples["plan-reminder"])).status).toBe(
      "dropped",
    );
    await setSentToday(10_000);
    expect((await sendTemplate("magic-link", to, samples["magic-link"])).status).toBe("sent");
    expect((await latestEmailTo(to)).subject).toBe("Your Moz Rewards sign-in link");
    expect(await countEmailsTo(to)).toBe(1);
  });

  it("every send counts against today; the count starts again at 00:00 UK", async () => {
    const to = testEmail("budget-count");
    await sendTemplate("staff-lockout", to, { reason: "second-factor" });
    await vi.waitFor(async () => {
      expect((await readEmailCounts()).sentToday).toBe(1);
    });
    const tomorrow = new Date(Date.now() + 24 * 3_600_000);
    expect((await readEmailCounts(tomorrow)).sentToday).toBe(0);
  });

  it("primary at its quota (429) → the same rendered template is delivered by the secondary", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (/api\.resend\.com/.test(url)) return new Response("{}", { status: 429 });
      return realFetch(input, init);
    });
    const to = mailableEmail("failover-template");
    const deliver = createEmailSender(
      { name: "resend", provider: emailProvider("resend", "re_test") },
      { name: "smtp", provider: emailProvider("smtp") },
    );
    const out = await sendTemplate("invoice-issued", to, samples["invoice-issued"], { deliver });
    expect(out).toEqual({ status: "sent", via: "smtp" });
    expect((await latestEmailTo(to)).subject).toBe("Moz Rewards invoice MOZ-000042");
  });
});

describe("[P2-11] C-89: notification emails re-check the recipient's link to the shop first", () => {
  const SCOPE = systemScope("test: plan reminders");

  async function remind(userId: string, shopId: string): Promise<{ id: string; createdAt: Date }> {
    const createdAt = new Date();
    const key = newId();
    const [id] = await transaction(SCOPE, (tx) =>
      notify(SCOPE, tx, [userId], {
        type: "plan_reminder",
        shopId,
        payload: { shopId, expiresOn: "2026-12-16", daysBefore: 14 },
        dedupe: { key, createdAt },
      }),
    );
    if (!id) throw new Error("no notification id");
    return { id, createdAt };
  }
  const job = (n: { id: string; createdAt: Date }, userId: string) => ({
    notificationId: n.id,
    userId,
    createdAt: n.createdAt.toISOString(),
  });

  it("an active owner gets the plan-reminder template", async () => {
    const owner = await makeUser({ email: testEmail("c89-owner") });
    const shop = await makeShop({ name: "Kettle & Crumb" });
    await makeStaff(shop.id, owner.id, "owner");
    const n = await remind(owner.id, shop.id);
    expect(await deliverNotificationEmail(job(n, owner.id))).toEqual({ status: "sent" });
    const mail = await latestEmailTo(owner.email);
    expect(mail.subject).toBe("Kettle & Crumb: your Moz Rewards plan ends on 16 Dec 2026");
    expect(mail.text).toContain("ends on 16 Dec 2026");
  });

  it("a recipient who is no longer an owner (or never was) gets nothing; no address is read", async () => {
    const shop = await makeShop();
    const former = await makeUser({ email: testEmail("c89-former") });
    const row = await makeStaff(shop.id, former.id, "owner");
    const other = await makeUser({ email: testEmail("c89-staff") });
    await makeStaff(shop.id, other.id, "staff");
    const toFormer = await remind(former.id, shop.id);
    const toStaff = await remind(other.id, shop.id);
    await makeStaff(shop.id, (await makeUser()).id, "owner"); // the shop keeps an owner
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, row.id));
    expect(await deliverNotificationEmail(job(toFormer, former.id))).toEqual({
      status: "skipped",
      reason: "recipient not in the audience",
    });
    expect(await deliverNotificationEmail(job(toStaff, other.id))).toEqual({
      status: "skipped",
      reason: "recipient not in the audience",
    });
    expect(await countEmailsTo(former.email)).toBe(0);
    expect(await countEmailsTo(other.email)).toBe(0);
  });

  it("a job naming another user than the notification's recipient is refused", async () => {
    const owner = await makeUser();
    const shop = await makeShop();
    await makeStaff(shop.id, owner.id, "owner");
    const n = await remind(owner.id, shop.id);
    const intruder = await makeUser({ email: testEmail("c89-intruder") });
    await makeStaff(shop.id, intruder.id, "owner");
    expect(await deliverNotificationEmail(job(n, intruder.id))).toEqual({
      status: "skipped",
      reason: "no such notification for this recipient",
    });
    expect(await countEmailsTo(intruder.email)).toBe(0);
  });
});
