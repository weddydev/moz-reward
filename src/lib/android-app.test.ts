import { describe, expect, it } from "vitest";
import {
  ANDROID_PACKAGES,
  assetLinks,
  androidPackageFor,
  OUR_APP_REFERRER,
  parseFingerprints,
} from "./android-app";

const UPLOAD = Array.from({ length: 32 }, () => "AB").join(":");
const PLAY = Array.from({ length: 32 }, () => "0F").join(":");

describe("Android app identity", () => {
  it("[P5-04] our own packages match as a referrer, and nothing else does", () => {
    for (const name of Object.values(ANDROID_PACKAGES)) {
      expect(OUR_APP_REFERRER.test(`android-app://${name}`)).toBe(true);
      expect(OUR_APP_REFERRER.test(`android-app://${name}/`)).toBe(true);
    }
    for (const other of [
      "android-app://com.google.android.gm/",
      "android-app://com.mozrewards.app.evil/",
      "android-app://com.mozrewards.application/",
      "android-app://comXmozrewards.app/",
      "https://example.com/android-app://com.mozrewards.app/",
      "",
    ])
      expect(OUR_APP_REFERRER.test(other)).toBe(false);
  });

  it("[P5-04] production has its own package; every other environment is the staging app", () => {
    expect(androidPackageFor("production")).toBe(ANDROID_PACKAGES.production);
    for (const appEnv of ["staging", "local", "test"] as const)
      expect(androidPackageFor(appEnv)).toBe(ANDROID_PACKAGES.staging);
  });

  it("[P5-04] reads several fingerprints in any letter case, once each", () => {
    expect(parseFingerprints(`${UPLOAD.toLowerCase()}, ${PLAY},${UPLOAD}`)).toEqual([UPLOAD, PLAY]);
    expect(parseFingerprints(undefined)).toEqual([]);
    expect(parseFingerprints("")).toEqual([]);
  });

  it.each([
    ["too short (SHA-1)", UPLOAD.slice(0, 59)],
    ["too long", `${UPLOAD}:AB`],
    ["no colons", UPLOAD.replaceAll(":", "")],
    ["not hex", UPLOAD.replace("AB", "ZZ")],
    ["one good, one bad", `${PLAY},nonsense`],
  ])("[P5-04] refuses a fingerprint that is %s", (_name, value) => {
    expect(parseFingerprints(value)).toBeNull();
  });

  it("[P5-04] trusts no app until a fingerprint is configured", () => {
    expect(assetLinks("production", [])).toEqual([]);
    expect(assetLinks("production", [UPLOAD, PLAY])).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "com.mozrewards.app",
          sha256_cert_fingerprints: [UPLOAD, PLAY],
        },
      },
    ]);
  });
});
