import { describe, expect, it, vi } from "vitest";
import {
  createEmailSender,
  type EmailMessage,
  EmailProviderError,
} from "@/server/integrations/email";
import { JobDeferral } from "@/server/jobs/defer";
import { EMAIL_TEMPLATE_IDS } from "./ids";
import { emailSamples } from "./samples";
import { sendTemplate, sendTemplateFromJob } from "./send";

const APP = "http://localhost:3000";
const NOW = new Date("2026-12-02T10:00:00Z");
const samples = emailSamples(APP);

function harness(sentToday: number, weeklyToday = 0, resendToday = 0) {
  const sent: EmailMessage[] = [];
  const deps = {
    now: NOW,
    cap: 400,
    resendCap: 100,
    appUrl: APP,
    counts: () => Promise.resolve({ sentToday, weeklyToday, resendToday }),
    deliver: (m: EmailMessage) => {
      sent.push(m);
      return Promise.resolve({ via: "resend" as const });
    },
  };
  return { sent, deps };
}

describe("[P2-11] sendTemplate applies the budget before anything is rendered or sent", () => {
  it.each([
    // [template, sent today, expected]: each threshold from both sides (DECISIONS 2 Dec)
    ["plan-reminder", 319, "sent"],
    ["plan-reminder", 320, "dropped"],
    ["application-received", 359, "sent"],
    ["application-received", 360, "deferred"],
    ["staff-invite", 360, "deferred"],
    ["data-export-ready", 360, "deferred"],
    ["invoice-issued", 401, "deferred"],
    ["magic-link", 400, "sent"],
    ["staff-lockout", 10_000, "sent"],
    ["passkey-changed", 10_000, "sent"],
    ["account-recovery-notice", 10_000, "sent"],
    ["account-recovery-confirm", 10_000, "sent"],
    ["account-email-changed", 10_000, "sent"],
    ["account-phone-changed", 10_000, "sent"],
    ["ops-alert", 10_000, "sent"],
    ["staff-second-factor-reset", 10_000, "sent"],
    ["staff-second-factor-notice", 10_000, "sent"],
    ["password-reset-link", 10_000, "sent"],
    ["password-reset-refused", 10_000, "sent"],
    ["password-changed", 10_000, "sent"],
    ["password-changed-notice", 10_000, "sent"],
  ] as const)("%s at %i sent today → %s", async (id, count, expected) => {
    const { sent, deps } = harness(count);
    const out = await sendTemplate(id, "someone@example.test", samples[id] as never, deps);
    expect(out.status).toBe(expected);
    expect(sent).toHaveLength(expected === "sent" ? 1 : 0);
  });

  it("a deferred mail waits for 00:00 UK the next day", async () => {
    const { deps } = harness(360);
    const out = await sendTemplate(
      "deletion-confirmed",
      "x@example.test",
      samples["deletion-confirmed"],
      deps,
    );
    expect(out).toEqual({ status: "deferred", until: new Date("2026-12-03T00:00:00Z") });
  });

  it("props given as a function are not built when the mail won't go (no token minted)", async () => {
    const build = vi.fn(() => Promise.resolve(samples["staff-invite"]));
    const { deps } = harness(360);
    expect((await sendTemplate("staff-invite", "x@example.test", build, deps)).status).toBe(
      "deferred",
    );
    expect(build).not.toHaveBeenCalled();
    const ok = harness(0);
    expect((await sendTemplate("staff-invite", "x@example.test", build, ok.deps)).status).toBe(
      "sent",
    );
    expect(build).toHaveBeenCalledOnce();
  });

  it("an unreadable counter fails open: the mail is sent", async () => {
    const { sent, deps } = harness(0);
    deps.counts = () => Promise.reject(new Error("redis down"));
    const out = await sendTemplate(
      "plan-reminder",
      "x@example.test",
      samples["plan-reminder"],
      deps,
    );
    expect(out.status).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("the message carries the template id as its kind, the rendered parts and the recipient", async () => {
    const { sent, deps } = harness(0);
    await sendTemplate("staff-invite", "new.staff@example.test", samples["staff-invite"], deps);
    expect(sent[0]).toMatchObject({
      kind: "staff-invite",
      to: "new.staff@example.test",
      subject: "You're invited to join The Copper Kettle on Moz Rewards",
    });
    expect(sent[0]?.html).toContain("Accept the invite");
    expect(sent[0]?.text).toContain(`${APP}/staff/invite?token=sample-token`);
  });
});

describe("[P2-16] the admit hook (the /join confirmation's own ceiling)", () => {
  it("admit false → dropped: nothing rendered, built or sent", async () => {
    const { sent, deps } = harness(0);
    const props = vi.fn(() => Promise.resolve(samples["application-received"]));
    const out = await sendTemplate("application-received", "a@example.test", props, {
      ...deps,
      admit: () => Promise.resolve(false),
    });
    expect(out.status).toBe("dropped");
    expect(props).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("admit true → sent; it is asked only once the budget says send (no slot spent on a deferred mail)", async () => {
    const admit = vi.fn(() => Promise.resolve(true));
    const ok = harness(359);
    const out = await sendTemplate(
      "application-received",
      "a@example.test",
      samples["application-received"],
      {
        ...ok.deps,
        admit,
      },
    );
    expect(out.status).toBe("sent");
    expect(ok.sent).toHaveLength(1);
    expect(admit).toHaveBeenCalledTimes(1);
    const late = harness(360);
    const parked = await sendTemplate(
      "application-received",
      "a@example.test",
      samples["application-received"],
      {
        ...late.deps,
        admit,
      },
    );
    expect(parked.status).toBe("deferred");
    expect(admit).toHaveBeenCalledTimes(1);
  });
});

describe("[P2-11] from a job: a deferred mail parks the job (never dropped)", () => {
  it("throws JobDeferral for the next UK day (+ up to 5 min spread)", async () => {
    const { deps } = harness(360);
    const err = await sendTemplateFromJob(
      "application-received",
      "x@example.test",
      samples["application-received"],
      deps,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobDeferral);
    const until = (err as JobDeferral).until.getTime();
    expect(until).toBeGreaterThanOrEqual(Date.parse("2026-12-03T00:00:00Z"));
    expect(until).toBeLessThan(Date.parse("2026-12-03T00:05:00Z"));
  });

  it("a dropped reminder is reported, not thrown (nothing to retry)", async () => {
    const { deps } = harness(320);
    await expect(
      sendTemplateFromJob("plan-reminder", "x@example.test", samples["plan-reminder"], deps),
    ).resolves.toEqual({ status: "dropped" });
  });
});

describe("[P2-11] provider failover with both providers mocked", () => {
  const provider = (fail?: string) => {
    const got: EmailMessage[] = [];
    return {
      got,
      provider: {
        send: (m: EmailMessage) => {
          got.push(m);
          return fail ? Promise.reject(new EmailProviderError("resend", fail)) : Promise.resolve();
        },
      },
    };
  };

  it("the primary answering 429 → the same rendered mail goes via the secondary", async () => {
    const primary = provider("http-429");
    const fallback = provider();
    const deliver = createEmailSender(
      { name: "resend", provider: primary.provider },
      { name: "brevo", provider: fallback.provider },
    );
    const { deps } = harness(0);
    const out = await sendTemplate("magic-link", "x@example.test", samples["magic-link"], {
      ...deps,
      deliver,
    });
    expect(out).toEqual({ status: "sent", via: "brevo" });
    expect(fallback.got).toEqual(primary.got);
    expect(fallback.got[0]?.subject).toBe("Your Moz Rewards sign-in link");
  });

  it("[P5-14] from 70 of Resend's 100 a reminder goes via Brevo first, and via Resend if Brevo fails", async () => {
    for (const [resendToday, brevoFails, via] of [
      [69, undefined, "resend"],
      [70, undefined, "brevo"],
      [70, "http-500", "resend"],
    ] as const) {
      const deliver = createEmailSender(
        { name: "resend", provider: provider().provider },
        { name: "brevo", provider: provider(brevoFails).provider },
      );
      const { deps } = harness(0, 0, resendToday);
      const out = sendTemplate("plan-reminder", "x@example.test", samples["plan-reminder"], {
        ...deps,
        deliver,
      });
      expect(await out).toEqual({ status: "sent", via });
    }
  });

  it("[P5-14] from 70 of Resend's 100 a security notice goes via Brevo first too; a sign-in link stays with Resend", async () => {
    for (const [id, via] of [
      ["admin-owner-alert", "brevo"],
      ["magic-link", "resend"],
    ] as const) {
      const deliver = createEmailSender(
        { name: "resend", provider: provider().provider },
        { name: "brevo", provider: provider().provider },
      );
      const { deps } = harness(0, 0, 70);
      const out = sendTemplate(id, "x@example.test", samples[id] as never, { ...deps, deliver });
      expect(await out, id).toEqual({ status: "sent", via });
    }
  });

  it("[P5-14] with Resend's share used up a sign-in link goes via Brevo; a password link still goes via Resend, and asks no counter", async () => {
    for (const [id, via, asked] of [
      ["magic-link", "brevo", 1],
      ["password-reset-link", "resend", 0],
    ] as const) {
      const deliver = createEmailSender(
        { name: "resend", provider: provider().provider },
        { name: "brevo", provider: provider().provider },
      );
      const { deps } = harness(0, 0, 100);
      const counts = vi.fn(deps.counts);
      const out = sendTemplate(id, "x@example.test", samples[id] as never, {
        ...deps,
        counts,
        deliver,
      });
      expect(await out, id).toEqual({ status: "sent", via });
      expect(counts, id).toHaveBeenCalledTimes(asked);
    }
  });

  it("both failing throws (a job then retries with backoff and dead-letters with an alert)", async () => {
    const deliver = createEmailSender(
      { name: "resend", provider: provider("http-500").provider },
      { name: "brevo", provider: provider("timeout").provider },
    );
    const { deps } = harness(0);
    await expect(
      sendTemplateFromJob("invoice-issued", "x@example.test", samples["invoice-issued"], {
        ...deps,
        deliver,
      }),
    ).rejects.toBeInstanceOf(EmailProviderError);
  });

  it.each(["http-500", "http-429"])(
    "[P5-14] Resend answering %s: a password link is not sent at all, every other mail goes via Brevo",
    async (why) => {
      for (const id of EMAIL_TEMPLATE_IDS) {
        const brevo = provider();
        const deliver = createEmailSender(
          { name: "resend", provider: provider(why).provider },
          { name: "brevo", provider: brevo.provider },
        );
        const { deps } = harness(0);
        const out = sendTemplate(id, "x@example.test", samples[id], { ...deps, deliver });
        if (id === "password-reset-link") {
          await expect(out).rejects.toThrow(`resend: ${why}`);
          expect(brevo.got).toHaveLength(0);
        } else {
          expect(await out, id).toEqual({ status: "sent", via: "brevo" });
          expect(brevo.got, id).toHaveLength(1);
        }
      }
    },
  );
});
