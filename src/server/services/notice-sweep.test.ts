import { describe, expect, it, vi } from "vitest";

const reported = vi.hoisted(() => [] as { where: string }[]);
vi.mock("@/server/observability/sentry", () => ({
  reportUnexpected: (_err: unknown, ctx: { where: string }) => reported.push(ctx),
}));
vi.mock("@/server/log", () => ({ log: () => ({ error: () => undefined }) }));
const transactions = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/server/repos/_base", () => ({
  transaction: <T>(_scope: unknown, fn: (tx: unknown) => Promise<T>) => {
    transactions.count += 1;
    return fn({});
  },
}));

const { NOTICE_PAGE, pageProgress, sendInPages, sweepNotices } = await import("./notice-sweep");
const SYSTEM = { kind: "system" } as never;
const NOW = new Date("2026-12-06T12:00:00Z");
const rows = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ membershipId: `m${String(from + i)}` }));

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

describe("[P3-08] P3-C close M3: one paged send loop for announcements and offer notices", () => {
  it("[P3-08] a full page keeps sending from its last member; a short page is the last and stamps the time", () => {
    expect(pageProgress(rows(NOTICE_PAGE), "m-prev", NOTICE_PAGE, NOW)).toEqual({
      write: {
        status: "sending",
        sendCursor: `m${String(NOTICE_PAGE - 1)}`,
        addRecipients: NOTICE_PAGE,
      },
      step: { done: false, status: "sending", sent: NOTICE_PAGE },
    });
    expect(pageProgress(rows(3), "m-prev", 2, NOW)).toEqual({
      write: { status: "sent", sendCursor: "m2", addRecipients: 2, sentAt: NOW },
      step: { done: true, status: "sent", sent: 2 },
    });
  });

  it("[P3-08] an empty page (the last page was exactly full) keeps the cursor and finishes", () => {
    expect(pageProgress([], "m99", 0, NOW).write).toEqual({
      status: "sent",
      sendCursor: "m99",
      addRecipients: 0,
      sentAt: NOW,
    });
    expect(pageProgress([], null, 0, NOW).write.sendCursor).toBeNull();
  });

  it("[P3-08] each page is its own transaction; reached members add up; the first done step ends it", async () => {
    transactions.count = 0;
    const steps = [
      { done: false, status: "sending" as const, sent: 100 },
      { done: false, status: "sending" as const, sent: 100 },
      { done: true, status: "sent" as const, sent: 7 },
      { done: true, status: "sent" as const, sent: 999 },
    ];
    const r = await sendInPages(SYSTEM, () =>
      Promise.resolve(steps.shift() ?? { done: true, status: "sent" }),
    );
    expect(r).toEqual({ status: "sent", recipients: 207 });
    expect(transactions.count).toBe(3);
  });

  it("[P3-08] a step that stops at once (missing, not due, not sent) reaches nobody", async () => {
    expect(
      await sendInPages(SYSTEM, () => Promise.resolve({ done: true, status: "not_sent" })),
    ).toEqual({
      status: "not_sent",
      recipients: 0,
    });
  });
});
