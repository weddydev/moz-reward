import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/.well-known/assetlinks.json/route";
import { env, parseServerEnv } from "@/server/env";
import { stubDeployedEnv } from "../support/deployed-env";

vi.mock("@/server/env", { spy: true });

const UPLOAD = Array.from({ length: 32 }, () => "AB").join(":");
const PLAY = Array.from({ length: 32 }, () => "0F").join(":");

/** The route's answer in a deployed environment with this setting, through the real env validation. */
const answer = async (
  appEnv: "staging" | "production",
  fingerprints: string | undefined,
): Promise<{ status: number; type: string | null; body: unknown }> => {
  stubDeployedEnv(appEnv);
  vi.stubEnv("ANDROID_CERT_FINGERPRINTS", fingerprints);
  const parsed = parseServerEnv(process.env);
  vi.mocked(env).mockReturnValue(parsed);
  const res = GET();
  return { status: res.status, type: res.headers.get("content-type"), body: await res.json() };
};

describe("/.well-known/assetlinks.json", () => {
  afterEach(() => {
    vi.mocked(env).mockReset();
    vi.unstubAllEnvs();
  });

  it.each([
    ["staging", "com.mozrewards.app.staging"],
    ["production", "com.mozrewards.app"],
  ] as const)(
    "[P5-04] %s answers 200 JSON with its own app and fingerprints",
    async (name, pkg) => {
      const got = await answer(name, `${UPLOAD.toLowerCase()},${PLAY}`);
      expect(got).toEqual({
        status: 200,
        type: "application/json",
        body: [
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: {
              namespace: "android_app",
              package_name: pkg,
              sha256_cert_fingerprints: [UPLOAD, PLAY],
            },
          },
        ],
      });
    },
  );

  it.each(["staging", "production"] as const)(
    "[P5-04] %s without a fingerprint answers an empty list: no app is trusted",
    async (name) => {
      expect(await answer(name, undefined)).toEqual({
        status: 200,
        type: "application/json",
        body: [],
      });
    },
  );
});
