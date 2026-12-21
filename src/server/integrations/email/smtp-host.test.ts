import { beforeEach, describe, expect, it, vi } from "vitest";
import { emailProvider } from "./index";

const smtp = vi.hoisted(() => ({ hosts: [] as unknown[], env: { SMTP_HOST: "localhost" } }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: { host: unknown }) => {
      smtp.hosts.push(options.host);
      return { sendMail: () => Promise.resolve() };
    },
  },
}));
vi.mock("@/server/env", () => ({
  env: () => ({ APP_ENV: "test", EMAIL_FROM: "test@test.moz.invalid", ...smtp.env }),
}));

const MESSAGE = { kind: "x", to: "a@example.test", subject: "s", text: "t" };

beforeEach(() => {
  smtp.hosts.length = 0;
  vi.resetModules();
});

describe("[P0-19] SMTP host (KI-387)", () => {
  it("connects to 127.0.0.1 for localhost: nodemailer asks DNS for the name, and an answer with only ::1 is refused", async () => {
    smtp.env.SMTP_HOST = "localhost";
    await emailProvider("smtp").send(MESSAGE);
    expect(smtp.hosts).toEqual(["127.0.0.1"]);
  });

  it("leaves any other host as configured", async () => {
    smtp.env.SMTP_HOST = "mail.example.test";
    const fresh = await import("./index");
    await fresh.emailProvider("smtp").send(MESSAGE);
    expect(smtp.hosts).toEqual(["mail.example.test"]);
  });
});
