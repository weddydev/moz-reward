import { describe, expect, it, vi } from "vitest";
import { countEmailSent, readEmailCounts, readUsage } from "@/server/ops/usage";

describe("[P5-12] the email counters: every mail a day, Resend's own a day and a month", () => {
  it("counts a mail into its UK day, and one sent by Resend into Resend's day and calendar month too", async () => {
    // Winter: UK time = UTC, so these two fall either side of the month end.
    const dec = new Date("2031-12-31T23:30:00Z");
    const jan = new Date("2032-01-01T00:30:00Z");
    const before = await readUsage(jan);
    countEmailSent("resend", dec);
    countEmailSent("resend", jan);
    countEmailSent("resend", jan);
    countEmailSent("brevo", jan);
    await vi.waitFor(async () => {
      const after = await readUsage(jan);
      expect(after.emailToday - before.emailToday).toBe(3);
      expect(after.resendToday - before.resendToday).toBe(2);
      expect(after.emailMonth - before.emailMonth).toBe(2);
      expect((await readEmailCounts(jan)).resendToday).toBe(after.resendToday);
    });
    expect((await readUsage(dec)).emailMonth).toBeGreaterThanOrEqual(1);
  });
});
