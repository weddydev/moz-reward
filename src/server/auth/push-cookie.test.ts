import { describe, expect, it } from "vitest";
import { PUSH_COOKIE_MAX_AGE_SEC, pushCookie, pushSessionTag } from "./push-cookie";

describe("[P5-02] push cookie", () => {
  it("https: __Host- name, Secure, HttpOnly, Lax, path /, explicit Max-Age", () => {
    expect(pushCookie("https://staging.example.co.uk")).toEqual({
      name: "__Host-moz-push",
      options: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: PUSH_COOKIE_MAX_AGE_SEC,
      },
    });
  });
  it("plain http (local, E2E): moz-push without Secure, still HttpOnly", () => {
    const c = pushCookie("http://localhost:3100");
    expect(c.name).toBe("moz-push");
    expect(c.options.secure).toBe(false);
    expect(c.options.httpOnly).toBe(true);
  });
  it("lasts 30 days at most", () => {
    expect(PUSH_COOKIE_MAX_AGE_SEC).toBe(2_592_000);
  });
  it("holds a one-way tag that differs per session, never the session id", () => {
    expect(pushSessionTag("session-a")).toMatch(/^[\w-]{43}$/);
    expect(pushSessionTag("session-a")).not.toContain("session-a");
    expect(pushSessionTag("session-a")).not.toBe(pushSessionTag("session-b"));
  });
});
