import { describe, expect, it } from "vitest";
import type { PasswordLink } from "@/lib/password-reset";
import { passwordLinkNote } from "./view";

describe("[P5-14] the line about the last password link", () => {
  const askedAt = new Date("2026-12-24T09:00:00Z");
  const now = new Date("2026-12-24T09:10:00Z");
  const base: PasswordLink = {
    askedAt,
    expiresAt: null,
    mailed: false,
    refused: false,
    used: false,
  };

  it("says each state in words, and nothing when there is no link", () => {
    expect(passwordLinkNote(undefined, now)).toBeNull();
    expect(passwordLinkNote(base, askedAt)).toBe("Password link on its way.");
    expect(passwordLinkNote(base, now)).toBe("Password link not sent: send it again.");
    const mailed = { ...base, mailed: true, expiresAt: new Date("2026-12-24T09:31:00Z") };
    expect(passwordLinkNote(mailed, now)).toBe(
      "Password link sent. It works until 09:31, 24 Dec 2026.",
    );
    expect(passwordLinkNote(mailed, new Date("2026-12-24T09:31:00Z"))).toBe(
      "Password link expired: send it again.",
    );
    expect(passwordLinkNote({ ...mailed, used: true }, now)).toBe(
      "Password changed with an emailed link.",
    );
  });
});
