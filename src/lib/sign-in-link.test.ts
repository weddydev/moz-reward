import { describe, expect, it } from "vitest";
import { confirmPageUrl, MAX_RETURN_LENGTH } from "./sign-in-link";

const APP = "https://moz.example";
const TOKEN = "a".repeat(128);
const link = (callbackURL: string): URL => {
  const verify = new URL("/api/auth/magic-link/verify", APP);
  verify.searchParams.set("token", TOKEN);
  verify.searchParams.set("callbackURL", callbackURL);
  return new URL(confirmPageUrl(verify.toString(), APP));
};

describe("[P5-14] the email link's return path has a length limit (C-231)", () => {
  it("keeps a return path up to the limit", () => {
    const path = `/shops/${"x".repeat(MAX_RETURN_LENGTH - 7)}`;
    expect(link(path).searchParams.get("returnTo")).toBe(path);
  });

  it("goes to the default page above it, counted as sent (percent-encoded)", () => {
    expect(link(`/shops/${"x".repeat(MAX_RETURN_LENGTH - 6)}`).searchParams.has("returnTo")).toBe(
      false,
    );
    expect(link(`/shops/${"é".repeat(400)}`).searchParams.has("returnTo")).toBe(false);
  });

  it("the longest link's form fits the confirm route's 4 KB, whatever its characters", () => {
    // "/" and "%" take three characters each in a form body.
    const returnTo = `/a?${"/".repeat(MAX_RETURN_LENGTH - 3)}`;
    expect(link(returnTo).searchParams.get("returnTo")).toBe(returnTo);
    const form = new URLSearchParams({ token: TOKEN, returnTo }).toString();
    expect(form.length).toBeLessThan(4 * 1024);
  });
});
