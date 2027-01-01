import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Env from "@/server/env";
import { countEmailSent } from "@/server/ops/usage";
import {
  createEmailSender,
  type EmailMessage,
  type EmailProvider,
  emailProvider,
  EmailProviderError,
  sendEmail,
} from "./index";

vi.mock("@/server/ops/usage", () => ({ countEmailSent: vi.fn() }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof Env>();
  return {
    ...actual,
    env: () => ({ ...actual.env(), EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "k" }),
  };
});

const logged = vi.hoisted(() => ({ warn: [] as unknown[][], error: [] as unknown[][] }));
vi.mock("@/server/log", () => ({
  log: () => ({
    warn: (...args: unknown[]) => logged.warn.push(args),
    error: (...args: unknown[]) => logged.error.push(args),
  }),
}));

const MESSAGE: EmailMessage = {
  kind: "magic-link",
  to: "someone@example.test",
  subject: "Your sign-in link",
  text: "https://app.example/sign-in/confirm?token=secret-token",
};

function fake(outcome: "ok" | Error): EmailProvider & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    send: (m) => {
      if (outcome !== "ok") return Promise.reject(outcome);
      sent.push(m);
      return Promise.resolve();
    },
  };
}

beforeEach(() => {
  logged.warn.length = 0;
  logged.error.length = 0;
});

describe("[P0-19] email failover: primary, then the secondary (ARCHITECTURE §10)", () => {
  it("uses the primary when it works; the fallback is untouched", async () => {
    const primary = fake("ok");
    const fallback = fake("ok");
    const send = createEmailSender(
      { name: "resend", provider: primary },
      { name: "brevo", provider: fallback },
    );
    expect(await send(MESSAGE)).toEqual({ via: "resend" });
    expect(primary.sent).toHaveLength(1);
    expect(fallback.sent).toHaveLength(0);
    expect(logged.warn).toHaveLength(0);
  });

  it.each([
    ["quota reached", "http-429"],
    ["server error", "http-503"],
    ["timeout", "timeout"],
  ])(
    "fails over when the primary fails (%s), logging the reason but never the address or body",
    async (_label, reason) => {
      const fallback = fake("ok");
      const send = createEmailSender(
        { name: "resend", provider: fake(new EmailProviderError("resend", reason)) },
        { name: "brevo", provider: fallback },
      );
      expect(await send(MESSAGE)).toEqual({ via: "brevo" });
      expect(fallback.sent).toEqual([MESSAGE]);
      expect(logged.warn).toHaveLength(1);
      const line = JSON.stringify(logged.warn);
      expect(line).toContain(reason);
      expect(line).toContain("magic-link");
      expect(line).not.toContain(MESSAGE.to);
      expect(line).not.toContain("secret-token");
    },
  );

  it("both failing throws one error naming each provider's reason, without the address", async () => {
    const send = createEmailSender(
      { name: "resend", provider: fake(new EmailProviderError("resend", "http-429")) },
      { name: "brevo", provider: fake(new EmailProviderError("brevo", "timeout")) },
    );
    const err = await send(MESSAGE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailProviderError);
    expect((err as Error).message).toBe("brevo: resend http-429; brevo timeout");
    expect(JSON.stringify([logged.warn, logged.error])).not.toContain(MESSAGE.to);
  });

  it("without a fallback (local/test), the primary's error is thrown as is", async () => {
    const failure = new EmailProviderError("smtp", "ECONNECTION");
    const send = createEmailSender({ name: "smtp", provider: fake(failure) });
    await expect(send(MESSAGE)).rejects.toBe(failure);
  });
});

describe("[P5-14] a mail that must not have its link tracked never goes through Brevo (H-116, T-35)", () => {
  const PRIVATE: EmailMessage = { ...MESSAGE, kind: "password-reset-link", noTrackedLinks: true };

  it("[P5-12] nor through Mailjet, until its test mail shows our own link (H-153)", async () => {
    const mailjet = fake("ok");
    const failure = new EmailProviderError("resend", "http-500");
    const send = createEmailSender(
      { name: "resend", provider: fake(failure) },
      { name: "mailjet", provider: mailjet },
    );
    await expect(send(PRIVATE)).rejects.toBe(failure);
    expect(mailjet.sent).toHaveLength(0);
  });

  it.each([
    ["an error", "http-500"],
    ["its daily limit reached", "http-429"],
    ["a timeout", "timeout"],
  ])(
    "Resend fails (%s): Brevo is never asked and Resend's own error is thrown",
    async (_l, why) => {
      const brevo = fake("ok");
      const failure = new EmailProviderError("resend", why);
      const send = createEmailSender(
        { name: "resend", provider: fake(failure) },
        { name: "brevo", provider: brevo },
      );
      await expect(send(PRIVATE)).rejects.toBe(failure);
      expect(brevo.sent).toHaveLength(0);
      expect(JSON.stringify([failure.message, logged])).not.toMatch(/secret-token|someone@/);
    },
  );

  it("Brevo as the primary is passed over too; alone, it refuses the mail", async () => {
    const brevo = fake("ok");
    const resend = fake("ok");
    const swapped = createEmailSender(
      { name: "brevo", provider: brevo },
      { name: "resend", provider: resend },
    );
    expect(await swapped(PRIVATE)).toEqual({ via: "resend" });
    expect(resend.sent).toHaveLength(1);
    const alone = createEmailSender({ name: "brevo", provider: brevo });
    await expect(alone(PRIVATE)).rejects.toBeInstanceOf(EmailProviderError);
    expect(brevo.sent).toHaveLength(0);
  });
});

describe("[P5-13] W7 (A8): an .invalid address never reaches a real provider", () => {
  const to = "play-review@mozrewards.invalid";

  it("Resend and Brevo are handed nothing, and it isn't an error a job would retry", async () => {
    for (const name of ["resend", "brevo"] as const) {
      const [first, second] = [fake("ok"), fake("ok")];
      const send = createEmailSender(
        { name, provider: first },
        { name: name === "resend" ? "brevo" : "resend", provider: second },
      );
      // Said to be unsent, so it isn't counted into Resend's day either (P5-14).
      expect(await send({ ...MESSAGE, to })).toEqual({ via: name, unsent: true });
      await send({ ...MESSAGE, to: "Someone <x@SHOP.INVALID>" });
      expect([first.sent, second.sent]).toEqual([[], []]);
    }
    expect(JSON.stringify(logged.warn)).not.toContain("play-review");
  });

  it("local and test mail (smtp) still goes, and so does a real address that only looks like one", async () => {
    const smtp = fake("ok");
    await createEmailSender({ name: "smtp", provider: smtp })({ ...MESSAGE, to });
    const resend = fake("ok");
    await createEmailSender({ name: "resend", provider: resend })({
      ...MESSAGE,
      to: "a@invalid.example.com",
    });
    expect([smtp.sent.length, resend.sent.length]).toEqual([1, 1]);
  });
});

describe("[P5-14] sendEmail counts what a provider took", () => {
  it("one sent mail is counted, one for an .invalid address is not", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}")));
    await sendEmail({ ...MESSAGE, to: "play-review@mozrewards.invalid" });
    expect(countEmailSent).not.toHaveBeenCalled();
    await sendEmail(MESSAGE);
    expect(vi.mocked(countEmailSent).mock.calls).toEqual([["resend"]]);
    vi.unstubAllGlobals();
  });
});

describe("[P5-14] why a provider could not be reached", () => {
  it.each([
    ["ECONNREFUSED", "resend: refused"],
    ["ENOTFOUND", "resend: refused"],
    ["ECONNRESET", "resend: network"],
  ])("%s → %s (only a connection that never opened is a refusal)", async (code, message) => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(
        new TypeError("fetch failed", { cause: Object.assign(new Error(), { code }) }),
      ),
    );
    const sent = emailProvider("resend", "key").send(MESSAGE);
    await expect(sent).rejects.toThrow(new EmailProviderError("resend", message.slice(8)));
    vi.unstubAllGlobals();
  });
});
