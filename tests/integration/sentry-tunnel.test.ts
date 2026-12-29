import { describe, expect, it } from "vitest";
import { POST } from "@/app/api/monitoring/route";
import { BROWSER_SENTRY_DSN } from "@/lib/sentry-scrub";
import {
  envelopeUrl,
  filterEnvelope,
  TUNNEL_MAX_BYTES,
  tunnelResponse,
} from "@/server/observability/tunnel";
import { readUsage } from "@/server/ops/usage";
import { chunkedBody } from "../support/chunked-body";

/** P0-13: the browser's Sentry tunnel is not an open relay and never forwards PII or non-error items. */
const DSN = "https://publickey@o123.ingest.sentry.io/456";
const ORIGIN = "http://localhost:3000";

function envelope(dsn: string, items: Array<[Record<string, unknown>, unknown]>): string {
  return [
    JSON.stringify({ dsn, sent_at: new Date().toISOString() }),
    ...items.flatMap(([h, b]) => [JSON.stringify(h), JSON.stringify(b)]),
  ].join("\n");
}

const post = (body: string, headers: Record<string, string> = { origin: ORIGIN }): Request =>
  new Request(`${ORIGIN}/api/monitoring`, { method: "POST", headers, body });

function capture(): {
  calls: Array<{ url: string; body: string }>;
  forward: (u: string, b: string) => Promise<boolean>;
} {
  const calls: Array<{ url: string; body: string }> = [];
  return {
    calls,
    forward: async (url, body) => {
      calls.push({ url, body });
      return true;
    },
  };
}

const errorEvent = {
  message: "boom for jane@example.com",
  request: {
    url: "http://localhost:3000/sign-in/confirm?token=abc",
    headers: { Referer: "x", "User-Agent": "UA" },
  },
  user: { ip_address: "203.0.113.9" },
};

describe("[P0-13] Sentry tunnel (/api/monitoring)", () => {
  it("forwards our DSN's event items, scrubbed again, to the project's envelope endpoint", async () => {
    const box = capture();
    const res = await tunnelResponse(
      post(
        envelope(BROWSER_SENTRY_DSN, [
          [{ type: "event" }, errorEvent],
          [{ type: "session" }, { sid: "s" }],
        ]),
      ),
      { dsn: DSN, forward: box.forward, budget: () => Promise.resolve(true) },
    );
    expect(res.status).toBe(204);
    expect(box.calls).toHaveLength(1);
    expect(box.calls[0]?.url).toBe("https://o123.ingest.sentry.io/api/456/envelope/");
    const body = box.calls[0]?.body ?? "";
    expect(body).not.toMatch(/jane|token=abc|203\.0\.113\.9|"session"/);
    const lines = body.split("\n").filter(Boolean);
    expect(lines).toHaveLength(3); // header + one event item (header + payload)
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ dsn: DSN }); // the real DSN, added server-side
    expect(JSON.parse(lines[2] ?? "{}")).toMatchObject({
      environment: "test",
      tags: { process: "browser" },
    });
  });

  it("an envelope naming any other DSN is refused (never an open relay)", async () => {
    const box = capture();
    const res = await tunnelResponse(
      post(envelope("https://otherkey@o999.ingest.sentry.io/1", [[{ type: "event" }, errorEvent]])),
      { dsn: DSN, forward: box.forward },
    );
    expect(res.status).toBe(400);
    expect(box.calls).toHaveLength(0);
  });

  it("cross-site posts are refused; oversize and malformed envelopes too", async () => {
    const box = capture();
    const body = envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, errorEvent]]);
    expect(
      (
        await tunnelResponse(post(body, { origin: "https://evil.example" }), {
          dsn: DSN,
          forward: box.forward,
        })
      ).status,
    ).toBe(403);
    const big = envelope(BROWSER_SENTRY_DSN, [
      [{ type: "event" }, { message: "x".repeat(TUNNEL_MAX_BYTES) }],
    ]);
    expect((await tunnelResponse(post(big), { dsn: DSN, forward: box.forward })).status).toBe(413);
    expect(
      (await tunnelResponse(post("not json\n{}"), { dsn: DSN, forward: box.forward })).status,
    ).toBe(400);
    expect(box.calls).toHaveLength(0);
  });

  it("[P5-14] a body that declares no length, or a wrong one, is refused at 64 KB, not read whole", async () => {
    for (const headers of [{ origin: ORIGIN }, { origin: ORIGIN, "content-length": "10" }]) {
      const box = capture();
      const big = chunkedBody(TUNNEL_MAX_BYTES * 4);
      const req = new Request(`${ORIGIN}/api/monitoring`, { method: "POST", headers, ...big.init });
      expect((await tunnelResponse(req, { dsn: DSN, forward: box.forward })).status).toBe(413);
      expect(big.sent()).toBe(TUNNEL_MAX_BYTES + 1024);
      expect(big.cancelled()).toBe(true);
      expect(box.calls).toHaveLength(0);
    }
  });

  it("without SENTRY_DSN (local/test) envelopes are accepted and dropped", async () => {
    const box = capture();
    const res = await tunnelResponse(
      post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, errorEvent]])),
      {
        dsn: undefined,
        forward: box.forward,
      },
    );
    expect(res.status).toBe(204);
    expect(box.calls).toHaveLength(0);
  });

  it("an upstream failure is swallowed: the browser always gets 204", async () => {
    const res = await tunnelResponse(
      post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, errorEvent]])),
      {
        dsn: DSN,
        forward: () => Promise.reject(new Error("ECONNRESET")),
        budget: () => Promise.resolve(true),
      },
    );
    expect(res.status).toBe(204);
  });

  it("helpers: envelope URL from a DSN; only event items survive the filter", () => {
    expect(envelopeUrl("https://k@o1.ingest.de.sentry.io/42")).toBe(
      "https://o1.ingest.de.sentry.io/api/42/envelope/",
    );
    const f = filterEnvelope(
      envelope(BROWSER_SENTRY_DSN, [
        [{ type: "replay_event" }, {}],
        [{ type: "attachment" }, {}],
      ]),
    );
    expect(f?.events).toBe(0);
  });
});

describe("[P0-13] security review HIGH-1: the tunnel can't silence server reporting or burn the quota", () => {
  const always = (): Promise<boolean> => Promise.resolve(true);

  it.each<[string, unknown]>([
    ["breadcrumbs: {}", { breadcrumbs: {} }],
    ["a breadcrumb that is null", { breadcrumbs: [null] }],
    ["exception.values: {}", { exception: { values: {} } }],
    ["an exception that is null", { exception: { values: [null] } }],
    ["frames: {}", { exception: { values: [{ stacktrace: { frames: {} } }] } }],
    ["transaction: {}", { transaction: {} }],
    ["request.url: 5", { request: { url: 5 } }],
    ["request: text", { request: "x" }],
    ["an event that is a list", []],
  ])(
    "[P5-14] a malformed event (%s) is a 400: nothing thrown, so nothing reported, and no budget spent",
    async (_shape, event) => {
      const box = capture();
      let budget = 0;
      // An answer, not a rejection: Next's onRequestError (reportUnexpected) runs only for a handler that throws.
      const res = await tunnelResponse(
        post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, event]])),
        { dsn: DSN, forward: box.forward, budget: () => Promise.resolve(++budget > 0) },
      );
      expect(res.status).toBe(400);
      expect(box.calls).toHaveLength(0);
      expect(budget).toBe(0);
    },
  );

  it("[P5-14] an item header that is null, or a body cut off while it is sent, is a 400 too", async () => {
    const nullHeader = [JSON.stringify({ dsn: BROWSER_SENTRY_DSN }), "null", "{}"].join("\n");
    expect((await tunnelResponse(post(nullHeader), { dsn: DSN })).status).toBe(400);
    const cut = new ReadableStream({
      start: (c) => {
        c.error(new Error("aborted"));
      },
    });
    const request = new Request(`${ORIGIN}/api/monitoring`, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: cut,
      duplex: "half",
    } as RequestInit);
    expect((await POST(request)).status).toBe(400);
  });

  it("[P5-14] only the named fields of an event are forwarded, and no address keeps its query or invite code", async () => {
    const box = capture();
    const secret = "Jane Smith";
    const page = "https://moz.example/s/shop?ref=INVITE42";
    const event = {
      event_id: "0123456789abcdef0123456789abcdef",
      timestamp: 1_798_000_000.5,
      platform: "javascript",
      level: "error",
      surprise: secret,
      extra: { note: secret },
      contexts: { state: { value: secret } },
      request: { url: page, data: secret, headers: { "User-Agent": "UA", Cookie: secret } },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "x is undefined",
            surprise: secret,
            mechanism: { type: "onerror", handled: false, data: { note: secret } },
            stacktrace: {
              frames: [
                {
                  filename: page,
                  function: "render",
                  lineno: 3,
                  colno: 9,
                  in_app: true,
                  vars: { name: secret },
                  context_line: secret,
                  pre_context: [secret],
                },
              ],
            },
          },
        ],
      },
      breadcrumbs: [
        {
          timestamp: 1_798_000_000,
          category: "navigation",
          data: { from: page, to: "/wallet", note: secret },
        },
        { category: "fetch", type: "http", data: { method: "GET", url: page, status_code: 500 } },
      ],
    };
    const res = await tunnelResponse(
      post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, event]])),
      { dsn: DSN, forward: box.forward, budget: always },
    );
    expect(res.status).toBe(204);
    const body = box.calls[0]?.body ?? "";
    expect(body).not.toMatch(/Jane|INVITE42|surprise|context_line|"vars"/);
    const sent = JSON.parse(body.split("\n")[2] ?? "{}") as Record<string, unknown>;
    expect(sent).toMatchObject({
      event_id: event.event_id,
      timestamp: event.timestamp,
      platform: "javascript",
      level: "error",
      request: { headers: { "user-agent": "UA" } },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "x is undefined",
            mechanism: { type: "onerror", handled: false },
            stacktrace: {
              frames: [
                {
                  filename: "https://moz.example/s/shop",
                  function: "render",
                  lineno: 3,
                  colno: 9,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
      breadcrumbs: [
        { category: "navigation", data: { to: "/wallet" } },
        { category: "fetch", type: "http", data: { method: "GET", status_code: 500 } },
      ],
    });
  });

  it("an envelope naming another DSN is refused before any budget is touched", async () => {
    let budgetCalls = 0;
    const res = await tunnelResponse(
      post(
        envelope(
          "https://k@o9.ingest.sentry.io/9",
          Array.from(
            { length: 30 },
            () => [{ type: "event" }, errorEvent] as [Record<string, unknown>, unknown],
          ),
        ),
      ),
      {
        dsn: DSN,
        forward: capture().forward,
        budget: () => {
          budgetCalls++;
          return Promise.resolve(true);
        },
      },
    );
    expect(res.status).toBe(400);
    expect(budgetCalls).toBe(0);
  });

  it("only the first event of an envelope is forwarded; browser tags are replaced", async () => {
    const box = capture();
    const items = Array.from(
      { length: 30 },
      (_, i) =>
        [
          { type: "event" },
          { ...errorEvent, tags: { evil: `t${String(i)}`, user_email: "x@y.z" } },
        ] as [Record<string, unknown>, unknown],
    );
    await tunnelResponse(post(envelope(BROWSER_SENTRY_DSN, items)), {
      dsn: DSN,
      forward: box.forward,
      budget: always,
    });
    expect(box.calls).toHaveLength(1);
    const lines = (box.calls[0]?.body ?? "").split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[2] ?? "{}")).toMatchObject({ tags: { process: "browser" } });
    expect(lines[2]).not.toMatch(/evil|x@y\.z/);
  });

  it("the shared browser budget forwards at most 20 events per 10 minutes", async () => {
    const box = capture();
    for (let i = 0; i < 25; i++) {
      await tunnelResponse(post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, errorEvent]])), {
        dsn: DSN,
        forward: box.forward,
      });
    }
    expect(box.calls.length).toBeLessThanOrEqual(20);
    expect(box.calls.length).toBeGreaterThan(0);
  });

  it("an upstream rejection (Sentry over quota, 429) is not counted as sent", async () => {
    const before = (await readUsage()).sentryMonth;
    await tunnelResponse(post(envelope(BROWSER_SENTRY_DSN, [[{ type: "event" }, errorEvent]])), {
      dsn: DSN,
      forward: () => Promise.resolve(false),
      budget: always,
    });
    await new Promise((r) => setTimeout(r, 50));
    expect((await readUsage()).sentryMonth).toBe(before);
  });
});
