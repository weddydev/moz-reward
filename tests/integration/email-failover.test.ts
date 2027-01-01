import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmailSender, emailProvider } from "@/server/integrations/email";
import { mailableEmail } from "../fixtures/auth";
import { latestEmailTo } from "../support/mailpit";

const realFetch = globalThis.fetch;
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Answers the email providers' APIs with `status`; everything else (Mailpit) goes to the real network. */
function stubProviderApis(
  status: number,
  seen: Array<{ url: string; body: unknown; auth?: string | null }> = [],
  answer = "{}",
) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/api\.(resend|brevo|mailjet)\.com/.test(url)) {
      seen.push({
        url,
        body: JSON.parse(typeof init?.body === "string" ? init.body : "null") as unknown,
        auth: new Headers(init?.headers).get("authorization"),
      });
      return new Response(answer, { status });
    }
    return realFetch(input, init);
  });
  return seen;
}

describe("[P0-19] email failover (ARCHITECTURE §10: Resend → Brevo failover is tested)", () => {
  it("a primary at its quota (429) fails over and the mail is delivered by the secondary", async () => {
    stubProviderApis(429);
    const to = mailableEmail("failover");
    const send = createEmailSender(
      { name: "resend", provider: emailProvider("resend", "re_test") },
      { name: "smtp", provider: emailProvider("smtp") },
    );
    expect(
      await send({
        kind: "magic-link",
        to,
        subject: "Failover check",
        text: "Delivered by the secondary.",
      }),
    ).toEqual({ via: "smtp" });
    expect((await latestEmailTo(to)).subject).toBe("Failover check");
  });

  it("the Brevo provider sends the sender, recipient and both bodies in Brevo's shape", async () => {
    const seen = stubProviderApis(201);
    await emailProvider("brevo", "xkeysib-test").send({
      kind: "staff-lockout",
      to: "owner@example.test",
      subject: "Subject",
      text: "Plain",
      html: "<p>Rich</p>",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(seen[0]?.body).toMatchObject({
      sender: { email: expect.stringContaining("@") as unknown },
      to: [{ email: "owner@example.test" }],
      subject: "Subject",
      textContent: "Plain",
      htmlContent: "<p>Rich</p>",
    });
  });

  describe("[P5-12] Mailjet (H-153)", () => {
    const MAIL = {
      kind: "staff-lockout",
      to: "owner@example.test",
      subject: "Subject",
      text: "Plain",
      html: "<p>Rich</p>",
    };
    const sent = '{"Messages":[{"Status":"success","To":[{"Email":"owner@example.test"}]}]}';

    it("sends both bodies with click and open tracking off, signed in with key and secret", async () => {
      const seen = stubProviderApis(200, [], sent);
      await emailProvider("mailjet", "key:secret").send(MAIL);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.url).toBe("https://api.mailjet.com/v3.1/send");
      expect(seen[0]?.auth).toBe(`Basic ${Buffer.from("key:secret").toString("base64")}`);
      expect(seen[0]?.body).toEqual({
        Messages: [
          {
            From: expect.objectContaining({
              Email: expect.stringContaining("@") as unknown,
            }) as unknown,
            To: [{ Email: "owner@example.test" }],
            Subject: "Subject",
            TextPart: "Plain",
            HTMLPart: "<p>Rich</p>",
            TrackClicks: "disabled",
            TrackOpens: "disabled",
          },
        ],
      });
    });

    it.each([
      [
        "a message it refused",
        '{"Messages":[{"Status":"error","Errors":[{"ErrorMessage":"owner@example.test"}]}]}',
        "not accepted",
      ],
      ["no message at all", '{"Messages":[]}', "not accepted"],
      // It may have taken the mail, so a retry can send it twice: the log must say which case it was.
      ["something that isn't JSON", "<html>", "unreadable answer"],
    ])(
      "a 200 with %s is a failure, and says nothing of the recipient",
      async (_label, answer, reason) => {
        stubProviderApis(200, [], answer);
        const err: unknown = await emailProvider("mailjet", "key:secret")
          .send(MAIL)
          .catch((e: unknown) => e);
        expect(err).toMatchObject({ provider: "mailjet", reason });
        expect(String(err)).not.toContain("owner@");
      },
    );

    it("its daily limit (429) is a loggable reason", async () => {
      stubProviderApis(429);
      await expect(emailProvider("mailjet", "key:secret").send(MAIL)).rejects.toMatchObject({
        provider: "mailjet",
        reason: "http-429",
      });
    });
  });

  it("an API error becomes a loggable reason (status only)", async () => {
    stubProviderApis(503);
    await expect(
      emailProvider("resend", "re_test").send({
        kind: "x",
        to: "a@example.test",
        subject: "s",
        text: "t",
      }),
    ).rejects.toMatchObject({ provider: "resend", reason: "http-503" });
  });
});
