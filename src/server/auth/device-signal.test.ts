import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { log } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { purposeKey } from "@/server/security/keys";
import {
  captureDeviceSignal,
  DEVICE_CAPTURE_TIMEOUT_MS,
  deviceIpKey,
  deviceSignalFromHeaders,
} from "./device-signal";

vi.mock("@/server/observability/sentry", () => ({ reportUnexpected: vi.fn() }));

/**
 * [P4-08] C-102 device signals, the web side (plan §3 "Device signals"; design check M2–M4, S3, S5): what a signal
 * holds (browser family, an HMAC of the client IP by its own HKDF purpose, a header fingerprint only when the switch
 * is on) and that capturing one never fails or holds up the action it rides on.
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const caddy = (ip: string | null, extra: Record<string, string> = {}): Headers =>
  new Headers({
    "user-agent": IPHONE,
    ...(ip === null ? {} : { "x-forwarded-for": ip }),
    ...extra,
  });

const hmac = (purpose: "device-ip" | "ip-hash" | "device-fp", text: string): Buffer =>
  createHmac("sha256", purposeKey(purpose)).update(text).digest();

describe("[P4-08] deviceSignalFromHeaders (C-102)", () => {
  it("hashes the client IP with the device-ip key (32 bytes), never the audit log's ip-hash key", () => {
    const s = deviceSignalFromHeaders(caddy("203.0.113.9"), { trusted: "caddy" });
    expect(s.ipHash).toEqual(hmac("device-ip", "203.0.113.9"));
    expect(s.ipHash).toHaveLength(32);
    expect(s.ipHash?.equals(hmac("ip-hash", "203.0.113.9"))).toBe(false);
    expect(s.browser).toBe("Safari");
  });

  it("hashes IPv6 by its /64: two addresses in one /64 match, another /64 doesn't (S3)", () => {
    const a = deviceSignalFromHeaders(caddy("2001:db8:1:2::1"), { trusted: "caddy" });
    const b = deviceSignalFromHeaders(caddy("2001:db8:1:2:ffff:eeee:dddd:cccc"), {
      trusted: "caddy",
    });
    const c = deviceSignalFromHeaders(caddy("2001:db8:1:3::1"), { trusted: "caddy" });
    expect(a.ipHash).not.toBeNull();
    expect(a.ipHash?.equals(b.ipHash ?? Buffer.alloc(0))).toBe(true);
    expect(a.ipHash?.equals(c.ipHash ?? Buffer.alloc(0))).toBe(false);
    // An IPv4-mapped address is the IPv4 client.
    const mapped = deviceSignalFromHeaders(caddy("::ffff:203.0.113.9"), { trusted: "caddy" });
    expect(mapped.ipHash).toEqual(hmac("device-ip", "203.0.113.9"));
    expect(deviceIpKey("2001:db8:1:2::1")).toBe(deviceIpKey("2001:0db8:0001:0002:0:0:0:9"));
  });

  it("an unknown or missing client IP is NULL, never a shared hash (M4)", () => {
    // No proxy (local/test): every client looks like "local".
    expect(deviceSignalFromHeaders(caddy("203.0.113.9"), { trusted: "none" }).ipHash).toBeNull();
    // Behind Caddy without the header, or with something that isn't an address.
    expect(deviceSignalFromHeaders(caddy(null), { trusted: "caddy" }).ipHash).toBeNull();
    expect(deviceSignalFromHeaders(caddy("not-an-ip"), { trusted: "caddy" }).ipHash).toBeNull();
    expect(deviceSignalFromHeaders(new Headers(), { trusted: "cloudflare" }).ipHash).toBeNull();
    for (const v of ["local", "unknown", "", "999.1.1.1"]) expect(deviceIpKey(v)).toBeNull();
    // The browser is still recorded; a missing User-Agent is "Other".
    expect(deviceSignalFromHeaders(new Headers(), { trusted: "caddy" }).browser).toBe("Other");
  });

  it("the fingerprint switch is off by default (H1, option b): no fingerprint hash at all", () => {
    const s = deviceSignalFromHeaders(caddy("203.0.113.9", { "accept-language": "en-GB" }), {
      trusted: "caddy",
    });
    expect(s.fpHash).toBeNull();
    expect(
      deviceSignalFromHeaders(caddy("203.0.113.9"), { trusted: "caddy", fingerprint: false })
        .fpHash,
    ).toBeNull();
  });

  it("switched on: an HMAC (device-fp key) of User-Agent, Accept-Language and the two client hints", () => {
    const headers = caddy("203.0.113.9", {
      "accept-language": "en-GB,en;q=0.9",
      "sec-ch-ua-platform": '"iOS"',
      "sec-ch-ua-mobile": "?1",
    });
    const on = deviceSignalFromHeaders(headers, { trusted: "caddy", fingerprint: true });
    expect(on.fpHash).toEqual(
      hmac("device-fp", [IPHONE, "en-GB,en;q=0.9", '"iOS"', "?1"].join("\n")),
    );
    const otherLanguage = deviceSignalFromHeaders(
      caddy("203.0.113.9", { "accept-language": "fr-FR" }),
      { trusted: "caddy", fingerprint: true },
    );
    expect(otherLanguage.fpHash?.equals(on.fpHash ?? Buffer.alloc(0))).toBe(false);
    // The fingerprint never changes the IP hash.
    expect(on.ipHash).toEqual(hmac("device-ip", "203.0.113.9"));
  });
});

describe("[P4-08] captureDeviceSignal never fails or delays the action (S5)", () => {
  it("records, and reports a recorded signal", async () => {
    await expect(captureDeviceSignal("approval", () => Promise.resolve(true))).resolves.toBe(
      "recorded",
    );
    // The definer's daily cap (no new row) is still not an error.
    await expect(captureDeviceSignal("approval", () => Promise.resolve(false))).resolves.toBe(
      "capped",
    );
  });

  it("[P4-08] a capture that chooses not to record (a sign-in before its second factor) is `skipped`", async () => {
    await expect(
      captureDeviceSignal("sign_in", () => Promise.resolve("skipped" as const)),
    ).resolves.toBe("skipped");
  });

  it("a failing definer is logged and reported, never thrown", async () => {
    const error = vi.spyOn(log(), "error").mockImplementation(() => undefined);
    const outcome = await captureDeviceSignal("request", () =>
      Promise.reject(new Error("device_signals: refused")),
    );
    expect(outcome).toBe("failed");
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ source: "request" }),
      expect.stringContaining("device signal"),
    );
    expect(vi.mocked(reportUnexpected)).toHaveBeenCalledWith(expect.any(Error), {
      where: "device-signal:request",
    });
  });

  it("a slow definer is abandoned after the timeout and logged", async () => {
    const warn = vi.spyOn(log(), "warn").mockImplementation(() => undefined);
    const started = Date.now();
    const outcome = await captureDeviceSignal(
      "sign_in",
      () => new Promise<boolean>(() => undefined),
    );
    expect(outcome).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(DEVICE_CAPTURE_TIMEOUT_MS + 500);
    expect(DEVICE_CAPTURE_TIMEOUT_MS).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ source: "sign_in", timeoutMs: 200 }),
      expect.stringContaining("device signal"),
    );
  });
});
