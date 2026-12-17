import { beforeEach, describe, expect, it, vi } from "vitest";

const appEnv = vi.hoisted(() => ({ value: "test" }));
vi.mock("next/server", () => ({ connection: vi.fn(() => Promise.resolve()) }));
vi.mock("@/server/env", () => ({ env: () => ({ APP_ENV: appEnv.value }) }));

const { DevGate } = await import("./DevGate");

describe("[P0-10] /dev galleries are 404 in production (AC 9)", () => {
  beforeEach(() => {
    appEnv.value = "test";
  });

  it("renders the gallery locally and in tests", async () => {
    for (const value of ["local", "test"]) {
      appEnv.value = value;
      await expect(DevGate({ children: "gallery" })).resolves.toBeTruthy();
    }
  });

  it("[DR-02] is not found in production and on staging (public for the demo, T-23), and in an unknown environment", async () => {
    for (const value of ["production", "staging", "unknown"]) {
      appEnv.value = value;
      await expect(DevGate({ children: "gallery" }), value).rejects.toThrow(
        /NEXT_HTTP_ERROR_FALLBACK;404/,
      );
    }
  });
});
