import { createECDH, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PUSH_ENDPOINT_MAX,
  pushEndpointAllowed,
  pushEndpointHost,
  pushSubscriptionInput,
} from "./push-endpoint";

const p256dh = (): string => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString("base64url");
};
const auth = (): string => randomBytes(16).toString("base64url");
const device = "example-device-0001";

describe("[P3-07] push endpoint validation (security design MUST 2)", () => {
  it.each([
    `https://fcm.googleapis.com/fcm/send/${device}`,
    `https://updates.push.services.mozilla.com/wpush/v2/${device}`,
    `https://web.push.apple.com/${device}`,
    `https://db5p.notify.windows.com/w/?token=${device}`,
    `https://wns2-par02p.notify.windows.com/w/?token=${device}`,
  ])("accepts a real push service endpoint: %s", (endpoint) => {
    expect(pushEndpointAllowed(endpoint)).toBe(true);
  });

  it.each([
    [
      "user info that looks like the host",
      `https://fcm.googleapis.com@evil.com/fcm/send/${device}`,
    ],
    ["user info after the host", `https://fcm.googleapis.com:pw@evil.com/x`],
    ["the host as a prefix", `https://fcm.googleapis.com.evil.com/fcm/send/${device}`],
    ["the host in the path", `https://evil.com/fcm.googleapis.com/${device}`],
    ["a non-default port", `https://fcm.googleapis.com:8443/fcm/send/${device}`],
    ["the default port spelled out", `https://fcm.googleapis.com:443/fcm/send/${device}`],
    ["plain http", `http://fcm.googleapis.com/fcm/send/${device}`],
    ["IPv4 literal", `https://142.250.180.10/fcm/send/${device}`],
    ["IPv4 as one number", `https://2398073866/fcm/send/${device}`],
    ["IPv6 literal", `https://[2a00:1450:4009:81f::200a]/fcm/send/${device}`],
    ["IPv6 loopback", `https://[::1]/fcm/send/${device}`],
    ["an xn-- lookalike", `https://xn--fcm-googleapis-com-8kb.com/fcm/send/${device}`],
    ["a Unicode lookalike", `https://fcm.googleаpis.com/fcm/send/${device}`],
    ["a trailing dot", `https://fcm.googleapis.com./fcm/send/${device}`],
    ["upper case host", `https://FCM.googleapis.com/fcm/send/${device}`],
    ["upper case scheme", `HTTPS://fcm.googleapis.com/fcm/send/${device}`],
    ["two labels before notify.windows.com", `https://a.b.notify.windows.com/w/?token=${device}`],
    ["notify.windows.com itself", `https://notify.windows.com/w/?token=${device}`],
    ["windows host suffix trick", `https://db5p.notify.windows.com.evil.com/w/`],
    ["localhost", `https://localhost/${device}`],
    ["javascript:", "javascript:alert(1)"],
    ["no path", "https://fcm.googleapis.com/"],
    ["a fragment", `https://fcm.googleapis.com/fcm/send/${device}#x`],
    ["dot segments", `https://fcm.googleapis.com/fcm/../send/${device}`],
    ["backslashes", `https:\\\\fcm.googleapis.com\\fcm\\send\\${device}`],
    ["leading space", ` https://fcm.googleapis.com/fcm/send/${device}`],
    ["empty", ""],
    ["not a URL", "fcm.googleapis.com/fcm/send/x"],
  ])("refuses %s", (_what, endpoint) => {
    expect(pushEndpointAllowed(endpoint)).toBe(false);
  });

  it(`refuses an endpoint over ${String(PUSH_ENDPOINT_MAX)} characters, accepts one at the limit`, () => {
    const prefix = "https://fcm.googleapis.com/fcm/send/";
    const at = prefix + "a".repeat(PUSH_ENDPOINT_MAX - prefix.length);
    expect(at).toHaveLength(PUSH_ENDPOINT_MAX);
    expect(pushEndpointAllowed(at)).toBe(true);
    expect(pushEndpointAllowed(`${at}a`)).toBe(false);
  });

  it("the subscription schema is strict: keys of the right size and shape, nothing extra", () => {
    const ok = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${device}`,
      keys: { p256dh: p256dh(), auth: auth() },
    };
    expect(pushSubscriptionInput.safeParse(ok).success).toBe(true);
    const bad = [
      { ...ok, userId: "someone-else" },
      { ...ok, keys: { ...ok.keys, extra: "x" } },
      { ...ok, endpoint: "https://evil.com/x" },
      // 65 bytes without the 0x04 prefix (a compressed or random value)
      { ...ok, keys: { ...ok.keys, p256dh: Buffer.alloc(65, 2).toString("base64url") } },
      {
        ...ok,
        keys: {
          ...ok.keys,
          p256dh: Buffer.from(ok.keys.p256dh, "base64url").subarray(0, 33).toString("base64url"),
        },
      },
      // padded or standard base64 is not what browsers send
      { ...ok, keys: { ...ok.keys, auth: randomBytes(16).toString("base64") } },
      { ...ok, keys: { ...ok.keys, auth: randomBytes(15).toString("base64url") } },
      { ...ok, keys: { ...ok.keys, auth: randomBytes(17).toString("base64url") } },
      { endpoint: ok.endpoint },
    ];
    for (const input of bad) expect(pushSubscriptionInput.safeParse(input).success).toBe(false);
  });

  it("only the host of an endpoint is ever shown", () => {
    expect(pushEndpointHost(`https://fcm.googleapis.com/fcm/send/${device}`)).toBe(
      "fcm.googleapis.com",
    );
    expect(pushEndpointHost("nope")).toBeNull();
  });
});
