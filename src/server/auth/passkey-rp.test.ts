import { describe, expect, it } from "vitest";
import { getAuth } from "./auth";
import { afterPasskeyRegistration } from "./passkey-registration";
import { passkeyPluginOptions } from "./passkey-rp";
import { afterPasskeyVerification } from "./passkey-sign-in";

describe("[P5-14] passkey options are set, never left to the library (C-231, SECURITY §2, §14)", () => {
  it("user verification is required and a passkey is only added inside a session", () => {
    expect(passkeyPluginOptions()).toEqual({
      rpID: "localhost",
      rpName: "Moz Rewards",
      origin: "http://localhost:3000",
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      registration: { requireSession: true, afterVerification: afterPasskeyRegistration },
      authentication: { afterVerification: afterPasskeyVerification },
    });
  });

  it("Better Auth runs with them, and with an explicit fresh-session age", () => {
    const { plugins, session } = getAuth().options;
    expect(plugins.find((p) => p.id === "passkey")?.options).toEqual(passkeyPluginOptions());
    expect(session.freshAge).toBe(24 * 60 * 60);
  });
});
