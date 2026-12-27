import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_CONSENT_VERSION,
  resolveConsentVersion,
  SHOP_TERMS_VERSION,
} from "@/lib/consent-versions";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import { publicScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { applications, outbox, users } from "@/server/db/schema";
import type { AppError } from "@/server/errors";
import { POSTCODE_UNAVAILABLE_FIXTURE } from "@/server/integrations/postcodes";
import { sendApplicationReceived } from "@/server/jobs/application-received";
import { applicationMailKey, firstTimeToday, takeApplicationMailSlot } from "@/server/ops/usage";
import { transaction, withScope } from "@/server/repos/_base";
import { type Limiter, limiterRedis } from "@/server/security/rate-limit";
import { TURNSTILE_BYPASS_TOKEN } from "@/server/security/turnstile";
import {
  type ApplicationSubmission,
  REGISTRATION_LIMITS,
  REGISTRATION_MESSAGES,
  submitApplication,
} from "@/server/services/registration";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { testEmail } from "../fixtures/auth";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

/**
 * [P2-08] The public `/join` application (PRODUCT §15, SECURITY §6) against the real database, Redis limiter and
 * Mailpit. Turnstile runs in its local/test mode (bypass token) unless a test injects Cloudflare's answer.
 */

let ipSeq = 0;
/** A fresh documentation-range address per test, so per-IP buckets never meet. */
const freshIp = () => `198.51.100.${String((ipSeq++ % 250) + 1)}`;

const form = (over: Partial<ApplicationSubmission> = {}): ApplicationSubmission => ({
  submissionId: newId(),
  termsVersion: SHOP_TERMS_VERSION,
  businessName: "Brew & Bloom Café",
  tradingName: "",
  category: "cafe",
  ownerName: "Aisha Khan",
  email: testEmail("join"),
  phone: "07911 123456",
  addressLine1: "123 Camden High St",
  addressLine2: "",
  town: "London",
  postcode: "nw1 7jr",
  pin: null,
  googleBusinessLink: "",
  companiesHouseNumber: "",
  plan: "monthly",
  termsAccepted: true,
  ...over,
});

const submit = (
  input: ApplicationSubmission,
  ctx: Partial<Parameters<typeof submitApplication>[1]> = {},
) =>
  submitApplication(input, {
    ip: freshIp(),
    turnstileToken: TURNSTILE_BYPASS_TOKEN,
    ...ctx,
  });

const rowsFor = (email: string) =>
  db().select().from(applications).where(eq(applications.email, email.toLowerCase()));
const outboxFor = (applicationId: string) =>
  db()
    .select()
    .from(outbox)
    .where(and(eq(outbox.queue, "email"), eq(outbox.jobName, "application-received")))
    .then((rows) =>
      rows.filter(
        (r) =>
          (r.payload as { data: { applicationId: string } }).data.applicationId === applicationId,
      ),
    );

async function rejection(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    return err as AppError;
  }
  throw new Error("expected the submit to be refused");
}

describe("[P2-08] a valid application", () => {
  it("is stored pending with its confirmation mail in the outbox, and creates no user account", async () => {
    const input = form({ pin: { lat: 51.5419, lng: -0.1459 } });
    expect(await submit(input)).toEqual({ status: "received" });
    const [row] = await rowsFor(input.email);
    expect(row).toMatchObject({
      status: "pending",
      plan: "monthly",
      businessName: "Brew & Bloom Café",
      submissionId: input.submissionId,
      confirmationSentAt: null,
    });
    expect(row?.payload).toMatchObject({ phone: "+447911123456", postcode: "NW1 7JR" });
    expect(row?.dedupeUntil.getTime()).toBe((row?.createdAt.getTime() ?? 0) + 24 * 60 * 60 * 1000);
    const jobs = await outboxFor(row?.id ?? "");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.scopeKind).toBe("public");
    expect(await db().select().from(users).where(eq(users.email, input.email))).toHaveLength(0);
    expect(await countEmailsTo(input.email)).toBe(0); // sent by the worker, not the request
  });

  it("the job sends the P2-11 confirmation once, even when it runs twice", async () => {
    const input = form({ plan: "lifetime" });
    await submit(input);
    const [row] = await rowsFor(input.email);
    await sendApplicationReceived(row?.id ?? "");
    await sendApplicationReceived(row?.id ?? "");
    expect(await countEmailsTo(input.email)).toBe(1);
    const mail = await latestEmailTo(input.email);
    expect(mail.subject).toBe("We've received your Moz Rewards application");
    expect(mail.text).toContain("Hi Aisha,");
    expect(mail.text).toContain("Lifetime plan");
    const [after] = await rowsFor(input.email);
    expect(after?.confirmationSentAt).toBeInstanceOf(Date);
  });

  it("an email provider outage loses nothing: the job fails (and retries), then sends", async () => {
    const input = form();
    await submit(input);
    const [row] = await rowsFor(input.email);
    await expect(
      sendApplicationReceived(row?.id ?? "", {
        deliver: () => Promise.reject(new Error("all email providers down")),
      }),
    ).rejects.toThrow(/providers down/);
    expect((await rowsFor(input.email))[0]?.confirmationSentAt).toBeNull();
    await sendApplicationReceived(row?.id ?? "");
    expect(await countEmailsTo(input.email)).toBe(1);
  });

  it("stores HTML-looking and very long input as text, escaped in the mail", async () => {
    const input = form({
      businessName: "<b>Bold</b> & <script>x</script>",
      ownerName: `Zoë ${"a".repeat(70)}`,
      addressLine1: "x".repeat(100),
    });
    await submit(input);
    const [row] = await rowsFor(input.email);
    expect(row?.businessName).toBe("<b>Bold</b> & <script>x</script>");
    await sendApplicationReceived(row?.id ?? "");
    const mail = await latestEmailTo(input.email);
    expect(mail.html).not.toContain("<script>x</script>");
    expect(mail.html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
  });

  it("an email that already owns an active shop gets the same answer and no account change", async () => {
    const owner = await makeUser({ email: testEmail("join-owner") });
    const shop = await makeShop({ status: "active" });
    await makeStaff(shop.id, owner.id, "owner");
    const before = await db().select().from(users).where(eq(users.id, owner.id));
    expect(await submit(form({ email: owner.email.toUpperCase() }))).toEqual({
      status: "received",
    });
    expect(await db().select().from(users).where(eq(users.id, owner.id))).toEqual(before);
    expect(await rowsFor(owner.email)).toHaveLength(1);
  });

  it("postcodes.io down: the typed address still goes through (manual entry), with or without a pin", async () => {
    const input = form({ postcode: POSTCODE_UNAVAILABLE_FIXTURE, pin: { lat: 52.0, lng: -1.0 } });
    expect(await submit(input)).toEqual({ status: "received" });
    expect((await rowsFor(input.email))[0]?.payload.postcode).toBe(POSTCODE_UNAVAILABLE_FIXTURE);
  });
});

describe("[P2-08] duplicates and double submits", () => {
  it("a second application from the same email within 24 h (any case, spaces) → 'already received', one row", async () => {
    const email = testEmail("join-dup");
    expect(await submit(form({ email }))).toEqual({ status: "received" });
    expect(
      await submit(form({ email: `  ${email.toUpperCase()} `, businessName: "Other" })),
    ).toEqual({
      status: "already_received",
    });
    expect(await rowsFor(email)).toHaveLength(1);
  });

  it("the 24-hour window is the database's: an application from 25 hours ago doesn't block a new one", async () => {
    const email = testEmail("join-old");
    await submit(form({ email }));
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await db()
      .update(applications)
      .set({ createdAt: dayAgo, dedupeUntil: new Date(dayAgo.getTime() + 24 * 60 * 60 * 1000) })
      .where(eq(applications.email, email));
    expect(await submit(form({ email }))).toEqual({ status: "received" });
    expect(await rowsFor(email)).toHaveLength(2);
  });

  it("the same form submitted twice at once (double click) → one row, one outbox job", async () => {
    const input = form();
    const results = await Promise.all([submit(input), submit(input)]);
    expect(results.map((r) => r.status)).toContain("received");
    const rows = await rowsFor(input.email);
    expect(rows).toHaveLength(1);
    expect(await outboxFor(rows[0]?.id ?? "")).toHaveLength(1);
  });

  it("re-sending an accepted form (same submission id) answers 'received' and writes nothing", async () => {
    const input = form();
    await submit(input);
    expect(await submit(input)).toEqual({ status: "received" });
    expect(await rowsFor(input.email)).toHaveLength(1);
  });
});

describe("[P2-08] refusals write nothing", () => {
  it("every bad field comes back at once (server-side validation)", async () => {
    const input = form({
      phone: "+1 202 555 0143",
      postcode: "12345",
      companiesHouseNumber: "123",
    });
    const err = await rejection(submit(input));
    expect(err.code).toBe("VALIDATION");
    expect(Object.keys(err.fieldErrors ?? {}).sort()).toEqual([
      "companiesHouseNumber",
      "phone",
      "postcode",
    ]);
    expect(await rowsFor(input.email)).toHaveLength(0);
  });

  it("a well-formed postcode that doesn't exist, and a pin over 2 km from it, are refused", async () => {
    const missing = await rejection(submit(form({ postcode: "AB1 2CD" })));
    expect(missing.fieldErrors?.["postcode"]?.[0]).toMatch(/couldn't find that postcode/);
    const far = await rejection(submit(form({ pin: { lat: 51.6, lng: -0.1466 } })));
    expect(far.fieldErrors?.["pin"]?.[0]).toMatch(/more than 2 km/);
  });

  it("a missing, reused or expired Turnstile token is refused before any write", async () => {
    for (const reason of ["missing", "timeout-or-duplicate"]) {
      const input = form();
      const err = await rejection(
        submit(input, { verify: () => Promise.resolve({ ok: false, reason }) }),
      );
      expect(err.code).toBe("VALIDATION");
      expect(err.message).toMatch(/security check/);
      expect(await rowsFor(input.email)).toHaveLength(0);
    }
    const none = form();
    expect((await rejection(submit(none, { turnstileToken: null }))).code).toBe("VALIDATION");
  });

  it("Cloudflare unreachable → refused with a retry (503), nothing written", async () => {
    const input = form();
    const err = await rejection(
      submit(input, { verify: () => Promise.resolve({ ok: false, reason: "unavailable" }) }),
    );
    expect(err.code).toBe("UNAVAILABLE");
    expect(err.retryAfterSec).toBeGreaterThan(0);
    expect(await rowsFor(input.email)).toHaveLength(0);
  });

  it(`per IP: ${String(REGISTRATION_LIMITS.perIp.max)} an hour, then 429 with a friendly wait`, async () => {
    const ip = freshIp();
    for (let i = 0; i < REGISTRATION_LIMITS.perIp.max; i++) {
      await submit(form(), { ip });
    }
    const input = form();
    const err = await rejection(submit(input, { ip }));
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.message).toMatch(/Please try again in (an hour|\d+ minutes)/);
    expect(err.retryAfterSec).toBeGreaterThan(3000);
    expect(await rowsFor(input.email)).toHaveLength(0);
  });

  it(`per email: ${String(REGISTRATION_LIMITS.perEmail.max)} in 24 hours whatever the IP, then 429`, async () => {
    const email = testEmail("join-limit");
    for (let i = 0; i < REGISTRATION_LIMITS.perEmail.max; i++) {
      await submit(form({ email: i === 1 ? email.toUpperCase() : email }));
    }
    const err = await rejection(submit(form({ email })));
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.retryAfterSec).toBeGreaterThan(23 * 60 * 60);
  });

  it(`attempts per IP (SR-M1): ${String(REGISTRATION_LIMITS.attemptsPerIp.max)} in 10 minutes, bad token or bad form, then 429 before Cloudflare is asked`, async () => {
    const ip = freshIp();
    const verify = vi.fn(() =>
      Promise.resolve({ ok: false as const, reason: "invalid-input-response" }),
    );
    for (let i = 0; i < REGISTRATION_LIMITS.attemptsPerIp.max; i++) {
      const bad = i % 2 === 0 ? form() : form({ email: "not-an-email" });
      expect((await rejection(submit(bad, { ip, verify }))).code).toBe("VALIDATION");
    }
    const err = await rejection(submit(form(), { ip, verify }));
    expect(err.code).toBe("RATE_LIMITED");
    expect(verify).toHaveBeenCalledTimes(REGISTRATION_LIMITS.attemptsPerIp.max / 2);
  });

  it("a mistyped postcode doesn't use up the email's 3 a day (CR-M2): three refusals, then the right one is received", async () => {
    const email = testEmail("join-postcode");
    for (let i = 0; i < REGISTRATION_LIMITS.perEmail.max; i++) {
      const err = await rejection(submit(form({ email, postcode: "AB1 2CD" })));
      expect(err.fieldErrors?.["postcode"]?.[0]).toMatch(/couldn't find that postcode/);
    }
    expect(await submit(form({ email }))).toEqual({ status: "received" });
  });

  it("Redis down: the limits fail closed with a friendly 503, nothing written", async () => {
    const down: Limiter = ({ windowSec }) =>
      Promise.resolve({
        ok: false,
        remaining: 0,
        resetAt: new Date(Date.now() + windowSec * 1000),
        degraded: true,
      });
    const input = form();
    const err = await rejection(submit(input, { limiter: down }));
    expect(err.code).toBe("UNAVAILABLE");
    expect(await rowsFor(input.email)).toHaveLength(0);
  });
});

describe("[P2-16] /join confirmations stop at 50 a UK day (F1 verdict; FOLLOWUPS P2-B close L2)", () => {
  const todayKey = () => applicationMailKey(londonDay(new Date()));
  beforeEach(async () => {
    await limiterRedis().del(todayKey());
  });

  it("the 51st of the day is skipped: no mail, the row unstamped, the application kept, one alert", async () => {
    await limiterRedis().set(todayKey(), "50", "EX", 3_600);
    const input = form();
    await submit(input);
    const [row] = await rowsFor(input.email);
    const alertOnce = vi.fn(() => Promise.resolve());
    await sendApplicationReceived(row?.id ?? "", { ceiling: { alertOnce } });
    expect(await countEmailsTo(input.email)).toBe(0);
    const [after] = await rowsFor(input.email);
    expect(after?.status).toBe("pending");
    expect(after?.confirmationSentAt).toBeNull();
    expect(alertOnce).toHaveBeenCalledExactlyOnceWith(expect.any(Date), "ceiling");
  });

  it("under the ceiling the mail goes and takes one slot", async () => {
    const input = form();
    await submit(input);
    const [row] = await rowsFor(input.email);
    await sendApplicationReceived(row?.id ?? "");
    expect(await countEmailsTo(input.email)).toBe(1);
    expect(await limiterRedis().get(todayKey())).toBe("1");
  });

  it("a slot counts up and its key dies at the next 00:00 UK (a day across a clock change too)", async () => {
    // Future dates (an EXPIREAT in the past deletes the key at once): GMT, then the spring-forward day (31 Mar 2030).
    const cases = [
      { now: new Date("2030-12-06T23:59:00Z"), midnight: Date.parse("2030-12-07T00:00:00Z") },
      { now: new Date("2030-03-31T00:30:00Z"), midnight: Date.parse("2030-03-31T23:00:00Z") },
    ];
    for (const { now, midnight } of cases) {
      const key = applicationMailKey(londonDay(now));
      await limiterRedis().del(key);
      expect(await takeApplicationMailSlot(now)).toBe(1);
      expect(await takeApplicationMailSlot(now)).toBe(2);
      expect(await limiterRedis().expiretime(key)).toBe(midnight / 1000);
      await limiterRedis().del(key);
    }
  });

  it("firstTimeToday is true once per name per UK day", async () => {
    const name = `test-${newId()}`;
    expect(await firstTimeToday(name)).toBe(true);
    expect(await firstTimeToday(name)).toBe(false);
  });
});

/**
 * [P5-05] C-132: the application records which Shop Terms version was agreed, beside `terms_accepted_at`. The form
 * sends the version it showed; the server stores its own constant only when the two match, and refuses an earlier
 * or unknown version with a field message (as a stale marketing consent is refused). Rows from before versions keep
 * NULL, read as "v0", and still update (approval, the confirmation stamp).
 */
describe("[P5-05] the Shop Terms version is stored with the application (C-132)", () => {
  it("stores the version shown beside terms_accepted_at", async () => {
    const at = new Date("2026-12-13T10:00:00Z");
    const input = form();
    expect(await submit(input, { now: at })).toEqual({ status: "received" });
    const [row] = await rowsFor(input.email);
    expect(row?.termsVersion).toBe(SHOP_TERMS_VERSION);
    expect(row?.termsAcceptedAt.toISOString()).toBe(at.toISOString());
    expect(resolveConsentVersion("shop-terms", row?.termsVersion)).toEqual({
      label: SHOP_TERMS_VERSION,
      known: true,
    });
  });

  it("an earlier, unknown or empty version is refused on the terms box, and nothing is written", async () => {
    // `undefined`: a page opened before a deploy that didn't send it yet (P5-14).
    for (const termsVersion of ["2026-01-01", "not-a-version", "", undefined]) {
      const input = form({ termsVersion });
      const err = await rejection(submit(input));
      expect(err.code, termsVersion).toBe("VALIDATION");
      expect(err.fieldErrors, termsVersion).toEqual({
        termsAccepted: [REGISTRATION_MESSAGES.termsOutdated],
      });
      expect(await rowsFor(input.email)).toHaveLength(0);
    }
  });

  it("comes back with the other bad fields at once; an unticked box keeps its own message", async () => {
    const both = await rejection(submit(form({ termsVersion: "2026-01-01", phone: "123" })));
    expect(Object.keys(both.fieldErrors ?? {}).sort()).toEqual(["phone", "termsAccepted"]);
    const unticked = await rejection(
      submit(form({ termsVersion: "2026-01-01", termsAccepted: false })),
    );
    expect(unticked.fieldErrors?.["termsAccepted"]?.[0]).toMatch(/agree to the Shop Terms/);
  });

  it("a row from before versions reads as v0 and still updates; the web role may write the column, 1–32 characters", async () => {
    const id = newId();
    const email = testEmail("join-v0");
    await db().execute(sql`
      INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at)
      VALUES (${id}, ${email}, 'Old Café', 'monthly', '{"businessName":"Old Café"}'::jsonb, ${newId()}, now())`);
    const [old] = await rowsFor(email);
    expect(old?.termsVersion).toBeNull();
    expect(resolveConsentVersion("shop-terms", old?.termsVersion)).toEqual({
      label: LEGACY_CONSENT_VERSION,
      known: true,
    });
    // The CHECK (validated since 0147) allows NULL: an old row can still be stamped and approved.
    await db()
      .update(applications)
      .set({ confirmationSentAt: new Date() })
      .where(eq(applications.id, id));
    expect((await rowsFor(email))[0]?.confirmationSentAt).toBeInstanceOf(Date);
    // The length CHECK (1–32) holds for every writer, here the table owner.
    const tooLong = await db()
      .update(applications)
      .set({ termsVersion: "x".repeat(33) })
      .where(eq(applications.id, id))
      .then(
        () => "ok",
        (e: unknown) => (e as { cause?: { code?: string } }).cause?.code ?? "?",
      );
    expect(tooLong).toBe("23514");
    // The public scope (the /join request) may write the column (0137 grant), but only a known version: the INSERT
    // policy refuses anything else before the CHECK is reached (0147, C-313).
    const visitor = publicScope("P5-05 test: /join with a version");
    const insert = (version: string) =>
      transaction(visitor, (tx) =>
        withScope(
          visitor,
          (q) =>
            q.execute(sql`
              INSERT INTO applications (id, email, business_name, plan, payload, submission_id, terms_accepted_at,
                terms_version)
              VALUES (${newId()}, ${testEmail("join-nov")}, 'New Café', 'monthly', '{"businessName":"New Café"}'::jsonb,
                ${newId()}, now(), ${version})`),
          tx,
        ),
      ).then(
        () => "ok",
        (e: unknown) => (e as { cause?: { code?: string } }).cause?.code ?? "?",
      );
    expect(await insert(SHOP_TERMS_VERSION)).toBe("ok");
    expect(await insert("x".repeat(33))).toBe("42501");
  });
});
