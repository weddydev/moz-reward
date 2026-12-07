import { describe, expect, it, vi } from "vitest";
import { APPLICATION_MAIL_DAILY_CEILING } from "@/server/emails/budget";
import { admitApplicationMail, alertApplicationCeilingOnce } from "./application-received";

const NOW = new Date("2026-12-06T10:00:00Z");

describe("[P2-16] /join confirmations have their own daily ceiling (F1 verdict)", () => {
  it("the ceiling is 50 a UK day", () => {
    expect(APPLICATION_MAIL_DAILY_CEILING).toBe(50);
  });

  it.each([
    [1, true],
    [50, true],
    [51, false],
    [5_000, false],
  ])(
    "slot %i taken → admitted %s; over the ceiling alerts with reason 'ceiling'",
    async (taken, admitted) => {
      const alertOnce = vi.fn(() => Promise.resolve());
      const ok = await admitApplicationMail(NOW, { slot: () => Promise.resolve(taken), alertOnce });
      expect(ok).toBe(admitted);
      if (admitted) expect(alertOnce).not.toHaveBeenCalled();
      else expect(alertOnce).toHaveBeenCalledWith(NOW, "ceiling");
    },
  );

  it("an unreadable counter fails closed: skipped, alerted as 'counter_unavailable'", async () => {
    const alertOnce = vi.fn(() => Promise.resolve());
    const ok = await admitApplicationMail(NOW, {
      slot: () => Promise.reject(new Error("redis down")),
      alertOnce,
    });
    expect(ok).toBe(false);
    expect(alertOnce).toHaveBeenCalledWith(NOW, "counter_unavailable");
  });

  it("a failing alert never turns a skip into a send or a throw", async () => {
    const ok = await admitApplicationMail(NOW, {
      slot: () => Promise.resolve(51),
      alertOnce: () => Promise.reject(new Error("alert down")),
    });
    expect(ok).toBe(false);
  });

  it("the alert goes once a UK day; with the once-key unreadable it is raised anyway", async () => {
    const raise = vi.fn();
    const seen = new Set<string>();
    const first = (name: string) => Promise.resolve(!seen.has(name) && Boolean(seen.add(name)));
    await alertApplicationCeilingOnce(NOW, "ceiling", { first, raise });
    await alertApplicationCeilingOnce(NOW, "ceiling", { first, raise });
    expect(raise).toHaveBeenCalledTimes(1);
    expect(raise).toHaveBeenCalledWith({ ceiling: 50, reason: "ceiling" });
    await alertApplicationCeilingOnce(NOW, "counter_unavailable", {
      first: () => Promise.reject(new Error("redis down")),
      raise,
    });
    expect(raise).toHaveBeenCalledTimes(2);
  });
});
