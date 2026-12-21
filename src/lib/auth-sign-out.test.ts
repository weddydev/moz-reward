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
  it("true when the server ended the session; the client has no plugins", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe(true);
    expect(createAuthClient).toHaveBeenCalledWith();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("false when the sign-out answered with an error (offline)", async () => {
    signOut.mockResolvedValue({ data: null, error: { status: 0, message: "Failed to fetch" } });
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe(false);
  });

  it("false when the sign-out throws (the client's code couldn't load)", async () => {
    signOut.mockRejectedValue(new TypeError("Failed to fetch dynamically imported module"));
    const { endSession } = await import("./auth-sign-out");
    await expect(endSession()).resolves.toBe(false);
  });

  it("loads no auth client until it is called", async () => {
    await import("./auth-sign-out");
    expect(createAuthClient).not.toHaveBeenCalled();
  });

  describe("[P5-08] the client's code can't be fetched (a tab left open across a deploy: P5-C close)", () => {
    const fetchMock = vi.fn<typeof fetch>();
    beforeEach(() => {
      vi.doMock("better-auth/client", () => {
        throw new TypeError("Failed to fetch dynamically imported module: client.js");
      });
      vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => {
      vi.doUnmock("better-auth/client");
      vi.unstubAllGlobals();
      fetchMock.mockReset();
    });

    it("signs out with a plain same-origin POST to the sign-out endpoint, true when it answered ok", async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("/api/auth/sign-out");
      expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    });

    it("false when the endpoint refused (the session is not known to have ended)", async () => {
      fetchMock.mockResolvedValue(new Response("{}", { status: 403 }));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe(false);
    });

    it("false when the fallback fetch fails too (offline)", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const { endSession } = await import("./auth-sign-out");
      await expect(endSession()).resolves.toBe(false);
    });
  });
});
