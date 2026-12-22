import { describe, expect, it, vi } from "vitest";
import {
  classifyDenial,
  detectBrowser,
  queryCameraPermission,
  unblockSteps,
} from "./camera-permission";

describe("[DI-07] camera permission detection", () => {
  describe("queryCameraPermission", () => {
    it("[DI-07] returns the state from the Permissions API", async () => {
      vi.stubGlobal("navigator", {
        permissions: {
          query: vi.fn().mockResolvedValue({ state: "denied" }),
        },
      });
      expect(await queryCameraPermission()).toBe("denied");
    });

    it("[DI-07] returns 'unknown' when the API throws", async () => {
      vi.stubGlobal("navigator", {
        permissions: { query: vi.fn().mockRejectedValue(new Error("not supported")) },
      });
      expect(await queryCameraPermission()).toBe("unknown");
    });

    it("[DI-07] returns 'unknown' when navigator.permissions is missing", async () => {
      vi.stubGlobal("navigator", {});
      expect(await queryCameraPermission()).toBe("unknown");
    });
  });

  describe("detectBrowser", () => {
    const cases: [string, string, boolean, ReturnType<typeof detectBrowser>][] = [
      [
        "iPhone Safari",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
        false,
        "ios-safari",
      ],
      ["iPhone app", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", true, "ios-app"],
      ["Chrome Android", "Mozilla/5.0 (Linux; Android 14) Chrome/120.0", false, "chrome-android"],
      ["Android app", "Mozilla/5.0 (Linux; Android 14) Chrome/120.0", true, "android-app"],
      ["Desktop Chrome", "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0", false, "desktop-chrome"],
      ["Desktop Edge", "Mozilla/5.0 (Windows NT 10.0) Edg/120.0", false, "desktop-edge"],
      [
        "Firefox",
        "Mozilla/5.0 (Windows NT 10.0; rv:120.0) Gecko/20100101 Firefox/120.0",
        false,
        "other",
      ],
    ];

    for (const [label, ua, standalone, expected] of cases) {
      it(`[DI-07] detects ${label}`, () => {
        vi.stubGlobal("navigator", { userAgent: ua });
        vi.stubGlobal("window", {
          matchMedia: vi.fn().mockReturnValue({ matches: standalone }),
        });
        if (!ua.includes("iPhone") && !ua.includes("iPad")) {
          vi.stubGlobal("document", {});
        }
        expect(detectBrowser()).toBe(expected);
      });
    }
  });

  describe("unblockSteps", () => {
    it("[DI-07] returns steps for every browser variant", () => {
      const browsers = [
        "chrome-android",
        "android-app",
        "ios-safari",
        "ios-app",
        "desktop-chrome",
        "desktop-edge",
        "other",
      ] as const;
      for (const b of browsers) {
        const steps = unblockSteps(b);
        expect(steps.length).toBeGreaterThan(0);
        for (const s of steps) {
          expect(s.instruction).toBeTruthy();
        }
      }
    });

    it("[DI-07] iOS Safari mentions 'Reload and ask again'", () => {
      const steps = unblockSteps("ios-safari");
      expect(steps.some((s) => s.instruction.includes("Reload and ask again"))).toBe(true);
    });

    it("[DI-07] iOS app mentions Settings", () => {
      const steps = unblockSteps("ios-app");
      expect(steps.some((s) => s.instruction.includes("Settings"))).toBe(true);
    });
  });

  describe("classifyDenial", () => {
    it("[DI-07] returns 'denied' when the Permissions API says denied", async () => {
      vi.stubGlobal("navigator", {
        permissions: { query: vi.fn().mockResolvedValue({ state: "denied" }) },
      });
      expect(await classifyDenial()).toBe("denied");
    });

    it("[DI-07] returns 'dismissed' when the Permissions API says prompt", async () => {
      vi.stubGlobal("navigator", {
        permissions: { query: vi.fn().mockResolvedValue({ state: "prompt" }) },
      });
      expect(await classifyDenial()).toBe("dismissed");
    });

    it("[DI-07] returns 'dismissed' when the Permissions API is unavailable (Safari)", async () => {
      vi.stubGlobal("navigator", {
        permissions: { query: vi.fn().mockRejectedValue(new Error("not supported")) },
      });
      expect(await classifyDenial()).toBe("dismissed");
    });
  });
});
