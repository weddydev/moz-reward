import { describe, expect, it, vi } from "vitest";
import { e2eVapid } from "./e2e-vapid";
import { isVapidPrivateKey, isVapidPublicKey, vapidPublicKeyOf } from "../../src/lib/vapid-keys";

const PAIR = { publicKey: "PUB-A", privateKey: "PRIV-A" };
/** The env a build or E2E server runs with (the pair is only ever for APP_ENV=test). */
const T = { APP_ENV: "test" } as const;

describe("[P3-14] e2eVapid: a throwaway VAPID pair when the developer's env has none (KI-218)", () => {
  it("[P3-14] all three keys absent (or empty) → an ephemeral pair for the build and the server, marked ephemeral", () => {
    const generate = vi.fn(() => PAIR);
    const v = e2eVapid({ ...T, VAPID_PUBLIC_KEY: "", NEXT_PUBLIC_VAPID_PUBLIC_KEY: "" }, generate);
    expect(v.marker).toBe("ephemeral");
    expect(v.add).toEqual({
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: "PUB-A",
      VAPID_PUBLIC_KEY: "PUB-A",
      VAPID_PRIVATE_KEY: "PRIV-A",
      VAPID_SUBJECT: "mailto:hello@example.co.uk",
      E2E_VAPID: "ephemeral",
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("[P3-14] keeps a configured VAPID_SUBJECT with the ephemeral pair", () => {
    const v = e2eVapid({ ...T, VAPID_SUBJECT: "mailto:dev@example.co.uk" }, () => PAIR);
    expect(v.add.VAPID_SUBJECT).toBeUndefined();
  });

  it("[P3-14] configured keys are left untouched; the marker is a hash of the public key, never the key", () => {
    const generate = vi.fn(() => PAIR);
    const env = {
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: "PUB-CONFIGURED",
      VAPID_PUBLIC_KEY: "PUB-CONFIGURED",
      VAPID_PRIVATE_KEY: "PRIV-CONFIGURED",
    };
    const v = e2eVapid(env, generate);
    expect(v.add).toEqual({});
    expect(generate).not.toHaveBeenCalled();
    expect(v.marker).toMatch(/^configured:[0-9a-f]{16}$/);
    expect(v.marker).not.toContain("PUB-CONFIGURED");
    expect(
      e2eVapid({ ...env, NEXT_PUBLIC_VAPID_PUBLIC_KEY: "PUB-OTHER" }, generate).marker,
    ).not.toBe(v.marker);
  });

  it("[P3-14] a partial config is the developer's (the env schema reports it); no browser key is marked none", () => {
    const generate = vi.fn(() => PAIR);
    const v = e2eVapid({ VAPID_PRIVATE_KEY: "PRIV-ONLY" }, generate);
    expect(v.add).toEqual({});
    expect(v.marker).toBe("none");
    expect(generate).not.toHaveBeenCalled();
  });

  it("[P3-14] markers differ for ephemeral, configured and none, so the build fingerprint follows the inlined key", () => {
    const markers = new Set([
      e2eVapid(T, () => PAIR).marker,
      e2eVapid({ NEXT_PUBLIC_VAPID_PUBLIC_KEY: "PUB-A", VAPID_PUBLIC_KEY: "PUB-A" }, () => PAIR)
        .marker,
      e2eVapid({ VAPID_PRIVATE_KEY: "PRIV-ONLY" }, () => PAIR).marker,
    ]);
    expect(markers.size).toBe(3);
  });

  it("[P3-14] a child of an ephemeral run (pair passed down with E2E_VAPID) keeps that pair and stays ephemeral", () => {
    const first = e2eVapid(T, () => PAIR);
    const generate = vi.fn(() => ({ publicKey: "PUB-B", privateKey: "PRIV-B" }));
    const child = e2eVapid({ ...T, ...first.add }, generate);
    expect(child).toEqual({ add: {}, marker: "ephemeral" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("[P3-14] the default generator makes one valid pair per process (the build and the server share it)", () => {
    const a = e2eVapid(T);
    const b = e2eVapid(T);
    expect(a.add).toEqual(b.add);
    const pub = a.add.VAPID_PUBLIC_KEY ?? "";
    const priv = a.add.VAPID_PRIVATE_KEY ?? "";
    expect(isVapidPublicKey(pub)).toBe(true);
    expect(isVapidPrivateKey(priv)).toBe(true);
    expect(vapidPublicKeyOf(priv)).toBe(pub);
    expect(a.add.NEXT_PUBLIC_VAPID_PUBLIC_KEY).toBe(pub);
  });

  it.each([["local"], ["staging"], ["production"], [undefined]])(
    "[P4-10] a throwaway pair is refused for APP_ENV=%s (it may only reach a test build or server)",
    (appEnv) => {
      const generate = vi.fn(() => PAIR);
      expect(() => e2eVapid({ APP_ENV: appEnv }, generate)).toThrow(/APP_ENV=test/);
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it("[P4-10] configured keys need no check: the developer's own keys pass for any APP_ENV", () => {
    const env = {
      APP_ENV: "local",
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: "PUB-C",
      VAPID_PUBLIC_KEY: "PUB-C",
    };
    expect(e2eVapid(env, () => PAIR).add).toEqual({});
  });
});
