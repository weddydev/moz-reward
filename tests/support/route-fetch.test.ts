import { createServer, type Server } from "node:http";
import { request as playwrightRequest } from "@playwright/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readsRetryOnReset, retryOnReset } from "../e2e/support/route-fetch";
import type { AddressInfo } from "node:net";

describe("[P3-14] retryOnReset: one more try when the server reset an idle keep-alive socket (KI-112)", () => {
  it("[P3-14] answers the first try's result without a second call", async () => {
    const send = vi.fn().mockResolvedValue("ok");
    await expect(retryOnReset(send)).resolves.toBe("ok");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("[P3-14] sends once more after a reset socket and answers the second try", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("apiRequestContext.post: read ECONNRESET"))
      .mockResolvedValueOnce("ok");
    await expect(retryOnReset(send)).resolves.toBe("ok");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] retries only once: a second reset fails the call", async () => {
    const send = vi.fn().mockRejectedValue(new Error("socket hang up"));
    await expect(retryOnReset(send)).rejects.toThrow("socket hang up");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] never retries any other error", async () => {
    const send = vi.fn().mockRejectedValue(new Error("Timeout 30000ms exceeded"));
    await expect(retryOnReset(send)).rejects.toThrow("Timeout");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("[P6-01] readsRetryOnReset: a test's own GET and HEAD survive one reset socket (KI-112)", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  /** A real server that resets the first `resets` requests, then answers 200; and a real Playwright request context. */
  async function setup(resets: number) {
    const seen: string[] = [];
    server = createServer((req, res) => {
      seen.push(req.method ?? "");
      if (seen.length <= resets) req.socket.resetAndDestroy();
      else res.end("ok");
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const api = await playwrightRequest.newContext({ baseURL: `http://127.0.0.1:${port}` });
    return { api, seen };
  }

  it("[P6-01] without it, one reset fails a GET (the race as CI saw it)", async () => {
    const { api } = await setup(1);
    await expect(api.get("/")).rejects.toThrow("ECONNRESET");
    await api.dispose();
  });

  it.each(["get", "head"] as const)(
    "[P6-01] %s is sent once more after a reset",
    async (method) => {
      const { api, seen } = await setup(1);
      readsRetryOnReset(api);
      expect((await api[method]("/")).status()).toBe(200);
      expect(seen).toHaveLength(2);
      await api.dispose();
    },
  );

  it("[P6-01] a second reset still fails the call", async () => {
    const { api, seen } = await setup(2);
    readsRetryOnReset(api);
    await expect(api.get("/")).rejects.toThrow("ECONNRESET");
    expect(seen).toHaveLength(2);
    await api.dispose();
  });

  it("[P6-01] a POST is never sent twice", async () => {
    const { api, seen } = await setup(1);
    readsRetryOnReset(api);
    await expect(api.post("/")).rejects.toThrow("ECONNRESET");
    expect(seen).toEqual(["POST"]);
    await api.dispose();
  });
});
