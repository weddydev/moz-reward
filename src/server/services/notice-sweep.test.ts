import { describe, expect, it, vi } from "vitest";

const reported = vi.hoisted(() => [] as { where: string }[]);
vi.mock("@/server/observability/sentry", () => ({
  reportUnexpected: (_err: unknown, ctx: { where: string }) => reported.push(ctx),
}));
vi.mock("@/server/log", () => ({ log: () => ({ error: () => undefined }) }));

const { sweepNotices } = await import("./notice-sweep");

describe("[P3-08] P3-C close M2: one failing notice never stops the sweep", () => {
  it("[P3-08] a throwing send is counted, reported and skipped; the ones after it still go", async () => {
    const sent: string[] = [];
    const run = await sweepNotices("announcement", ["a", "poison", "b", "c"], (id) => {
      if (id === "poison") return Promise.reject(new Error("statement timeout"));
      sent.push(id);
      return Promise.resolve({ status: id === "c" ? "not_sent" : "sent", recipients: 3 });
    });
    expect(sent).toEqual(["a", "b", "c"]);
    expect(run).toEqual({ sent: 2, notSent: 1, recipients: 9, failed: 1 });
    expect(reported).toEqual([{ where: "announcements-send:announcement" }]);
  });
});
