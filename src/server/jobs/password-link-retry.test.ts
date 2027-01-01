import { UnrecoverableError } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EmailProviderError } from "@/server/emails/send";
import { opsAlert } from "@/server/security/alert";
import { JobDeferral } from "./defer";
import { mailPasswordLink } from "./password-link-retry";

vi.mock("@/server/security/alert", () => ({ opsAlert: vi.fn() }));

const ASKED = Date.parse("2027-01-04T10:00:00Z");
const MIN = 60_000;
const at = (minutes: number): Date => new Date(ASKED + minutes * MIN);

/** One run of the job `minutes` after the request; by default its quick tries are spent. */
const run = (minutes: number, reason: string, attemptsMade = 2): Promise<unknown> =>
  mailPasswordLink(
    { timestamp: ASKED, attemptsMade, opts: { attempts: 3 } },
    "reset-1",
    () => Promise.reject(new EmailProviderError("resend", reason)),
    () => at(minutes),
  ).catch((err: unknown) => err);

beforeEach(() => {
  vi.mocked(opsAlert).mockClear();
});

describe("[P5-14] a password link while Resend refuses mail", () => {
  it("the quick tries fail as they always did; then it waits longer and longer, and ends within 2 hours of the request", async () => {
    expect(await run(0, "http-503", 0)).toBeInstanceOf(EmailProviderError);
    expect(await run(0, "http-503", 1)).toBeInstanceOf(EmailProviderError);
    const waits: number[] = [];
    let now = 0;
    for (;;) {
      const err = await run(now, "http-503");
      if (!(err instanceof JobDeferral)) {
        // The last one goes to the dead letter, which has an alert of its own.
        expect(err).toBeInstanceOf(EmailProviderError);
        break;
      }
      now = (err.until.getTime() - ASKED) / MIN;
      waits.push(now);
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 115]);
  });

  it("the developers hear of it at every wait (alerts of a kind are deduplicated), with the reset's id and the reason only", async () => {
    // A queue that stood still: the first wait starts 20 minutes after the request.
    for (const minutes of [0, 20]) await run(minutes, "http-429");
    const alert = [
      "email.password_link_delayed",
      { resetId: "reset-1", reason: "resend: http-429" },
    ];
    expect(vi.mocked(opsAlert).mock.calls).toEqual([alert, alert]);
  });

  it.each(["http-500", "http-503", "http-429", "refused"])(
    "%s is a refusal: it waits",
    async (reason) => {
      expect(await run(0, reason)).toBeInstanceOf(JobDeferral);
    },
  );

  it.each(["timeout", "network", "http-401", "http-422"])(
    "%s isn't one (the mail may have arrived, or waiting doesn't help): dead letter at once",
    async (reason) => {
      expect(await run(0, reason)).toBeInstanceOf(EmailProviderError);
      expect(opsAlert).not.toHaveBeenCalled();
    },
  );

  it("a link too late to mail is a failed job, not a finished one; sent and skipped are finished", async () => {
    const job = { timestamp: ASKED, attemptsMade: 0, opts: { attempts: 3 } };
    await expect(
      mailPasswordLink(job, "reset-1", () => Promise.resolve("late" as const)),
    ).rejects.toThrow(UnrecoverableError);
    for (const done of ["sent", "skipped"] as const)
      expect(await mailPasswordLink(job, "reset-1", () => Promise.resolve(done))).toBe(done);
  });
});
