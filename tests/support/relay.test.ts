import { describe, expect, it, vi } from "vitest";
import { relay } from "../e2e/support/relay";
import type { APIRequestContext, APIResponse } from "@playwright/test";

// The fixtures module pulls in Playwright's test runner; the helper only needs its header builder.
vi.mock("../e2e/support/test", () => ({ testApiHeaders: () => ({ "x-test-api-token": "t" }) }));
// Outside a Playwright run `test.info()` throws (as in a global setup); a test can hand it a running test's report.
const info = vi.hoisted(() => ({ current: undefined as { annotations: unknown[] } | undefined }));
vi.mock("@playwright/test", () => ({
  test: {
    info: () => {
      if (!info.current) throw new Error("test.info() can only be called while test is running");
      return info.current;
    },
  },
}));

const SHOP = "8d0f8a3e-2a51-4c1b-9b8e-0c6f9f1a2b3c";

function answer(status: number, body: unknown): APIResponse {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: () => status >= 200 && status < 300,
    status: () => status,
    text: () => Promise.resolve(text),
    json: () => Promise.resolve(JSON.parse(text) as unknown),
  } as unknown as APIResponse;
}

function client(...replies: (APIResponse | Error)[]) {
  const post = vi.fn((_url: string, _opts: unknown) => {
    const next = replies.shift();
    if (!next) throw new Error("no more replies");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { request: { post } as unknown as APIRequestContext, post };
}

describe("[P3-14] relay(): the one path to /api/test/relay-realtime (KI-112, KI-77)", () => {
  it("[P3-14] posts the shop's id with the test-API header and answers how many hints were delivered", async () => {
    const { request, post } = client(answer(200, { delivered: 2 }));
    await expect(relay(request, SHOP, { pauseMs: 0 })).resolves.toBe(2);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/test/relay-realtime", {
      data: { shopId: SHOP },
      headers: { "x-test-api-token": "t" },
    });
  });

  it("[P3-14] sends once more after a reset socket (KI-112)", async () => {
    const { request, post } = client(
      new Error("apiRequestContext.post: read ECONNRESET"),
      answer(200, { delivered: 1 }),
    );
    await expect(relay(request, SHOP, { pauseMs: 0 })).resolves.toBe(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] retries a 5xx once after a pause and answers the second try (KI-77)", async () => {
    vi.useFakeTimers();
    try {
      const { request, post } = client(answer(500, ""), answer(200, { delivered: 3 }));
      const done = relay(request, SHOP);
      await vi.advanceTimersByTimeAsync(249);
      expect(post).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toBe(3);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("[P3-14] a second 5xx fails with the status and body", async () => {
    const { request, post } = client(answer(503, "busy"), answer(500, "Command timed out"));
    await expect(relay(request, SHOP, { pauseMs: 0 })).rejects.toThrow(
      "POST /api/test/relay-realtime answered 500: Command timed out",
    );
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] never retries a 4xx: fails at once with the status and body", async () => {
    const { request, post } = client(
      answer(400, { error: "invalid" }),
      answer(200, { delivered: 1 }),
    );
    await expect(relay(request, SHOP, { pauseMs: 0 })).rejects.toThrow(
      'POST /api/test/relay-realtime answered 400: {"error":"invalid"}',
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("[P3-14] never retries any other error", async () => {
    const { request, post } = client(new Error("Timeout 30000ms exceeded"));
    await expect(relay(request, SHOP, { pauseMs: 0 })).rejects.toThrow("Timeout");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("[P4-10] a 5xx retry adds a warning annotation to the running test, so a passing report shows it (KI-77)", async () => {
    info.current = { annotations: [] };
    try {
      const { request } = client(answer(503, "busy"), answer(200, { delivered: 1 }));
      await expect(relay(request, SHOP, { pauseMs: 0 })).resolves.toBe(1);
      expect(info.current.annotations).toEqual([
        {
          type: "warning",
          description: "/api/test/relay-realtime answered 503, retried once → 200",
        },
      ]);
    } finally {
      info.current = undefined;
    }
  });

  it("[P4-10] no retry, no annotation; outside a test (a global setup) the retry still answers", async () => {
    info.current = { annotations: [] };
    try {
      await expect(relay(client(answer(200, { delivered: 0 })).request, SHOP)).resolves.toBe(0);
      expect(info.current.annotations).toEqual([]);
    } finally {
      info.current = undefined;
    }
    const { request } = client(answer(500, ""), answer(200, { delivered: 2 }));
    await expect(relay(request, SHOP, { pauseMs: 0 })).resolves.toBe(2);
  });
});
