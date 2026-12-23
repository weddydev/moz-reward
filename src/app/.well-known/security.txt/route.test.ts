import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  env: {},
}));
vi.mock("@/server/env", () => ({ env: () => state.env }));

const { GET } = await import("./route");

const production = {
  APP_ENV: "production",
  APP_URL: "https://app.mozrewards.com",
  SECURITY_CONTACT: "mailto:security@mozrewards.com",
  SECURITY_TXT_EXPIRES: new Date("2027-12-01T00:00:00Z"),
};

describe("[P5-07] GET /.well-known/security.txt (criterion 12)", () => {
  beforeEach(() => {
    state.env = { ...production };
  });

  it("[P5-07] production: 200 text/plain with the contact and the fixed Expires, cached for a day", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    const body = await res.text();
    expect(body).toContain("Contact: mailto:security@mozrewards.com\n");
    expect(body).toContain("Expires: 2027-12-01T00:00:00Z\n");
  });

  it("[P5-07] 404 outside production (staging, local, test) and in production without the settings", async () => {
    for (const APP_ENV of ["staging", "local", "test"]) {
      state.env = { ...production, APP_ENV };
      expect(GET().status, APP_ENV).toBe(404);
    }
    state.env = { ...production, SECURITY_CONTACT: undefined };
    expect(GET().status).toBe(404);
    state.env = { ...production, SECURITY_TXT_EXPIRES: undefined };
    const res = GET();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("Contact");
  });
});
