import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkEmailHeaders, EmailHeaderError, ONE_CLICK_POST } from "./headers";
import { emailProvider, type EmailMessage } from "./index";

const sentMail = vi.hoisted(() => [] as Record<string, unknown>[]);
const appEnv = vi.hoisted(() => ({ value: "staging" }));
vi.mock("@/server/env", () => ({
  env: () => ({
    APP_ENV: appEnv.value,
    APP_URL: appEnv.value === "test" ? "http://localhost:3000" : "https://moz.example",
    EMAIL_FROM: "Moz Rewards <hello@moz.example>",
    SMTP_HOST: "localhost",
    SMTP_PORT: 1025,
  }),
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: (opts: Record<string, unknown>) => {
        sentMail.push(opts);
        return Promise.resolve({});
      },
    }),
  },
}));
vi.mock("@/server/log", () => ({ log: () => ({ warn: vi.fn(), error: vi.fn() }) }));
vi.mock("@/server/ops/usage", () => ({ countEmailSent: vi.fn() }));

const URL_HTTPS =
  "<https://moz.example/api/email/weekly-unsubscribe?token=v1.0190a8f0-0000-7000-8000-00000000000a.0190a8f0-0000-7000-8000-00000000000b.1796634000.AbC_-0123456789abcdefghijklmnopqrstuvwxyzAB>";
const ONE_CLICK = { "List-Unsubscribe": URL_HTTPS, "List-Unsubscribe-Post": ONE_CLICK_POST };

const strict = { allowHttp: false, appUrl: "https://moz.example" };

describe("[P3-12] email header allowlist (plan weekly-unsubscribe §3, RFC 8058)", () => {
  it("[P3-12] passes the two one-click headers through with their canonical names, whatever the case", () => {
    expect(checkEmailHeaders(ONE_CLICK, strict)).toEqual(ONE_CLICK);
    expect(
      checkEmailHeaders(
        { "list-unsubscribe": URL_HTTPS, "LIST-UNSUBSCRIBE-POST": ONE_CLICK_POST },
        strict,
      ),
    ).toEqual(ONE_CLICK);
    expect(checkEmailHeaders(undefined, strict)).toBeUndefined();
    expect(checkEmailHeaders({}, strict)).toBeUndefined();
  });

  it("[P3-12] refuses any other header name, and a name given twice in two spellings", () => {
    for (const bad of [
      { Bcc: "x@example.test" },
      { "Reply-To": "x@example.test" },
      { "X-List-Unsubscribe": URL_HTTPS },
      { "List-Unsubscribe": URL_HTTPS, "list-unsubscribe": URL_HTTPS },
    ]) {
      expect(() => checkEmailHeaders(bad, strict)).toThrow(EmailHeaderError);
    }
  });

  it("[P3-12] refuses CR/LF (header injection) and values off the one-URL shape", () => {
    for (const value of [
      `${URL_HTTPS}\r\nBcc: x@example.test`,
      `${URL_HTTPS}\n`,
      "<mailto:unsubscribe@moz.example>",
      `${URL_HTTPS}, <mailto:unsubscribe@moz.example>`,
      URL_HTTPS.replace("https://", "http://"),
      URL_HTTPS.slice(1, -1),
      URL_HTTPS.replace("?token=", "?token=a b"),
      URL_HTTPS.replace("?token=", "?t="),
      "<https://moz.example/?token=x>",
    ]) {
      expect(() =>
        checkEmailHeaders(
          { "List-Unsubscribe": value, "List-Unsubscribe-Post": ONE_CLICK_POST },
          strict,
        ),
      ).toThrow(EmailHeaderError);
    }
    for (const post of ["List-Unsubscribe=one-click", `${ONE_CLICK_POST}\r\nBcc: x`, ""]) {
      expect(() =>
        checkEmailHeaders({ "List-Unsubscribe": URL_HTTPS, "List-Unsubscribe-Post": post }, strict),
      ).toThrow(EmailHeaderError);
    }
    expect(() => checkEmailHeaders({ "List-Unsubscribe-Post": ONE_CLICK_POST }, strict)).toThrow(
      EmailHeaderError,
    );
  });

  it("[P3-12] the URL must be on this environment's APP_URL (a look-alike host is refused)", () => {
    for (const appUrl of [
      "https://staging.moz.example",
      "https://moz.example.evil.example",
      "https://moz.exampl",
    ]) {
      expect(() => checkEmailHeaders(ONE_CLICK, { allowHttp: false, appUrl })).toThrow(
        EmailHeaderError,
      );
    }
    expect(
      checkEmailHeaders(ONE_CLICK, { allowHttp: false, appUrl: "https://moz.example/" }),
    ).toEqual(ONE_CLICK);
  });

  it("[P3-12] plain http (and a port) only where allowed (local/test APP_URL)", () => {
    const local = "<http://localhost:3000/api/email/weekly-unsubscribe?token=abc.def>";
    expect(
      checkEmailHeaders(
        { "List-Unsubscribe": local },
        { allowHttp: true, appUrl: "http://localhost:3000" },
      ),
    ).toEqual({
      "List-Unsubscribe": local,
    });
    expect(() => checkEmailHeaders({ "List-Unsubscribe": local }, strict)).toThrow(
      EmailHeaderError,
    );
  });
});

describe("[P3-12] every provider sends the one-click headers (plan weekly-unsubscribe §3)", () => {
  const bodies: { url: string; body: Record<string, unknown> }[] = [];
  const message: EmailMessage = {
    kind: "weekly-owner",
    to: "owner@example.test",
    subject: "Brew & Bloom: your week on Moz Rewards",
    text: "…",
    html: "<p>…</p>",
    headers: ONE_CLICK,
  };

  beforeEach(() => {
    appEnv.value = "staging";
    bodies.length = 0;
    sentMail.length = 0;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      bodies.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return Promise.resolve(new Response('{"Messages":[{"Status":"success"}]}', { status: 200 }));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("[P3-12] Resend and Brevo get them in their JSON body's headers object", async () => {
    await emailProvider("resend", "re_key").send(message);
    await emailProvider("brevo", "brevo_key").send(message);
    expect(bodies.map((b) => b.url)).toEqual([
      "https://api.resend.com/emails",
      "https://api.brevo.com/v3/smtp/email",
    ]);
    for (const { body } of bodies) expect(body.headers).toEqual(ONE_CLICK);
  });

  it("[P5-12] Mailjet gets them in its message's Headers object", async () => {
    await emailProvider("mailjet", "key:secret").send(message);
    expect(bodies[0]?.body.Messages).toMatchObject([{ Headers: ONE_CLICK }]);
  });

  it("[P3-12] SMTP (nodemailer) gets them as headers", async () => {
    await emailProvider("smtp").send(message);
    expect(sentMail[0]?.headers).toEqual(ONE_CLICK);
  });

  it("[P3-12] a mail without headers sends no headers key; a bad header is refused before any request", async () => {
    const { headers: _h, ...plain } = message;
    await emailProvider("resend", "re_key").send(plain);
    expect(bodies[0]?.body).not.toHaveProperty("headers");
    await expect(
      emailProvider("brevo", "brevo_key").send({ ...message, headers: { Bcc: "x@example.test" } }),
    ).rejects.toThrow(EmailHeaderError);
    await expect(
      emailProvider("smtp").send({ ...message, headers: { Bcc: "x@example.test" } }),
    ).rejects.toThrow(EmailHeaderError);
    expect(bodies).toHaveLength(1);
    expect(sentMail).toHaveLength(0);
  });

  it("[P3-12] an http URL is sent only where APP_ENV is local or test", async () => {
    const local = {
      "List-Unsubscribe": "<http://localhost:3000/api/email/weekly-unsubscribe?token=a.b>",
    };
    await expect(
      emailProvider("resend", "re_key").send({ ...message, headers: local }),
    ).rejects.toThrow(EmailHeaderError);
    appEnv.value = "test";
    await emailProvider("resend", "re_key").send({ ...message, headers: local });
    expect(bodies[0]?.body.headers).toEqual(local);
  });
});
