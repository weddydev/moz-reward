import { afterEach, describe, expect, it, vi } from "vitest";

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
});
