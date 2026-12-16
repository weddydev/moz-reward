import { describe, expect, it, vi } from "vitest";
import { countEmailSent, readUsage } from "@/server/ops/usage";

describe("[P5-12] the monthly email counter (Resend's 3,000 a month)", () => {
  it("counts every sent email into its UK calendar month, separately from the day", async () => {
    // Winter: UK time = UTC, so these two fall either side of the month end.
    const dec = new Date("2031-12-31T23:30:00Z");
    const jan = new Date("2032-01-01T00:30:00Z");
    const before = await readUsage(jan);
    countEmailSent(dec);
    countEmailSent(jan);
    countEmailSent(jan);
    await vi.waitFor(async () => {
      const after = await readUsage(jan);
      expect(after.emailMonth - before.emailMonth).toBe(2);
      expect(after.emailToday - before.emailToday).toBe(2);
    });
    expect((await readUsage(dec)).emailMonth).toBeGreaterThanOrEqual(1);
  });
});
