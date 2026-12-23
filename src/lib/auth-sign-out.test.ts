import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signOut = vi.hoisted(() => vi.fn());
const createAuthClient = vi.hoisted(() => vi.fn(() => ({ signOut })));
vi.mock("better-auth/client", () => ({ createAuthClient }));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

/**
 * P5-08 step D: the sign-out button loads the plain Better Auth client (no passkey, 2FA or magic-link plugins) only
 * when pressed, so `/me` ships no auth client code (`src/lib/client-bundle.guard.test.ts`). The session has really
 * ended only on a clean answer: a failure (offline, or the client's code can't be fetched) keeps this phone's data.
 */
describe("[P5-08] endSession: sign-out through the plain client, loaded on press", () => {
  it("ended when the server ended the session; the client has no plugins", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe("ended");
    expect(createAuthClient).toHaveBeenCalledWith();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("unreachable when the sign-out got no answer (offline)", async () => {
    signOut.mockResolvedValue({ data: null, error: { status: 0, message: "Failed to fetch" } });
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe("unreachable");
  });

  it("unreachable when the sign-out throws", async () => {
    signOut.mockRejectedValue(new TypeError("Failed to fetch"));
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe("unreachable");
  });

  it.each([403, 429, 503])("[P5-14] refused when the server answered %i", async (status) => {
    signOut.mockResolvedValue({ data: null, error: { status, message: "" } });
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe("refused");
  });

  it.each([null, "<!doctype html>", { success: false }])(
    "[P5-14] refused when the answer doesn't say the session ended (%j)",
    async (data) => {
      signOut.mockResolvedValue({ data, error: null });
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("refused");
    },
  );

  describe("[P5-14] a server or network that never answers", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      // Back to the file's mock (doUnmock would bring the real client in).
      vi.doMock("better-auth/client", () => ({ createAuthClient }));
      vi.unstubAllGlobals();
    });

    it("[P5-14] the client's request: unreachable after 15 s, and the request is aborted", async () => {
      signOut.mockReturnValue(new Promise(() => undefined));
      const { endSession, SIGN_OUT_TIMEOUT_MS } = await import("./auth-sign-out");
      expect(SIGN_OUT_TIMEOUT_MS).toBe(15_000);
      const settled = vi.fn();
      const result = endSession().then(settled);
      await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS - 1);
      expect(settled).not.toHaveBeenCalled();
      const [options] = signOut.mock.calls[0] as [{ fetchOptions: { signal: AbortSignal } }];
      expect(options.fetchOptions.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(settled).toHaveBeenCalledWith("unreachable");
      expect(options.fetchOptions.signal.aborted).toBe(true);
    });

    it("[P5-14] the client's code: unreachable after 15 s, and its late arrival sends no live request", async () => {
      let arrive: () => void = () => undefined;
      const late = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      vi.doMock("better-auth/client", async () => {
        await late;
        return { createAuthClient };
      });
      const { endSession, SIGN_OUT_TIMEOUT_MS } = await import("./auth-sign-out");
      const result = endSession();
      await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
      await expect(result).resolves.toBe("unreachable");
      arrive();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(signOut).not.toHaveBeenCalled();
    });

    it("[P5-14] the fallback request: unreachable after 15 s, and the request is aborted", async () => {
      vi.doMock("better-auth/client", () => {
        throw new TypeError("Failed to fetch dynamically imported module: client.js");
      });
      const hanging = vi.fn<typeof fetch>(() => new Promise(() => undefined));
      vi.stubGlobal("fetch", hanging);
      vi.stubGlobal("reportError", vi.fn());
      const { endSession, SIGN_OUT_TIMEOUT_MS } = await import("./auth-sign-out");
      const result = endSession();
      await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
      await expect(result).resolves.toBe("unreachable");
      expect(hanging.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    });

    it("[P5-14] an answer in time leaves no timer behind", async () => {
      signOut.mockResolvedValue({ data: { success: true }, error: null });
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("ended");
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("loads no auth client until it is called", async () => {
    await import("./auth-sign-out");
    expect(createAuthClient).not.toHaveBeenCalled();
  });

  describe("[P5-08] the client's code can't be fetched (a tab left open across a deploy: P5-C close)", () => {
    const fetchMock = vi.fn<typeof fetch>();
    const reported = vi.fn();
    beforeEach(() => {
      vi.doMock("better-auth/client", () => {
        throw new TypeError("Failed to fetch dynamically imported module: client.js");
      });
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("reportError", reported);
      vi.stubGlobal("navigator", { onLine: true });
    });
    afterEach(() => {
      vi.doUnmock("better-auth/client");
      vi.unstubAllGlobals();
      fetchMock.mockReset();
    });

    it("signs out with a plain same-origin POST that follows no redirect, ended when it answered success", async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("ended");
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("/api/auth/sign-out");
      expect(init).toMatchObject({
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    });

    it.each(["{}", '{"success":false}', "null", "<!doctype html>"])(
      "[P5-14] refused when a 200 doesn't say success: true (%s)",
      async (body) => {
        fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
        const { endSession } = await import("./auth-sign-out");
        await expect(endSession()).resolves.toBe("refused");
      },
    );

    it("[P5-14] reports the failed load before the fallback request", async () => {
      fetchMock.mockResolvedValue(new Response('{"success":true}', { status: 200 }));
      const { endSession } = await import("./auth-sign-out");
      await endSession();
      expect(reported).toHaveBeenCalledOnce();
      expect(reported.mock.calls[0]?.[0]).toBeInstanceOf(Error);
      expect(reported.mock.invocationCallOrder[0]).toBeLessThan(
        fetchMock.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it("[P5-14] offline, the failed load is no news: nothing is reported", async () => {
      vi.stubGlobal("navigator", { onLine: false });
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("unreachable");
      expect(reported).not.toHaveBeenCalled();
    });

    it.each([403, 429, 503])("refused when the endpoint answered %i", async (status) => {
      fetchMock.mockResolvedValue(new Response("{}", { status }));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("refused");
    });

    it("unreachable when the fallback fetch fails too (offline, or a redirect)", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe("unreachable");
    });
  });
});
