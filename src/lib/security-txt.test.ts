import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SECURITY_TXT_MIN_DAYS_LEFT,
  securityTxt,
  VULNERABILITY_DISCLOSURE_PATH,
} from "./security-txt";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("[P5-07] security.txt (RFC 9116, criterion 12)", () => {
  it("[P5-07] carries Contact, a fixed Expires, Preferred-Languages, Policy and Canonical, one field per line", () => {
    const text = securityTxt({
      contact: "mailto:security@mozrewards.com",
      expires: new Date("2027-12-01T00:00:00Z"),
      appUrl: "https://app.mozrewards.com",
    });
    expect(text.split("\n")).toEqual([
      "Contact: mailto:security@mozrewards.com",
      "Expires: 2027-12-01T00:00:00Z",
      "Preferred-Languages: en",
      `Policy: https://app.mozrewards.com${VULNERABILITY_DISCLOSURE_PATH}`,
      "Canonical: https://app.mozrewards.com/.well-known/security.txt",
      "",
    ]);
  });

  it("[P5-07] an APP_URL with a trailing slash gives no double slash", () => {
    const text = securityTxt({
      contact: "https://app.mozrewards.com/security",
      expires: new Date("2027-12-01T00:00:00Z"),
      appUrl: "https://app.mozrewards.com/",
    });
    expect(text).toContain("Canonical: https://app.mozrewards.com/.well-known/security.txt\n");
    expect(text).not.toContain("//.well-known");
  });

  it(`[P5-07] LOW-11: production's committed Expires is at most a year ahead and this fails ${String(SECURITY_TXT_MIN_DAYS_LEFT)} days before it lapses (renew it: RUNBOOK)`, () => {
    const file = readFileSync(
      path.join(process.cwd(), "infra", "deploy", "production.env"),
      "utf8",
    );
    const value = (key: string): string | undefined =>
      file
        .split("\n")
        .find((line) => line.startsWith(`${key}=`))
        ?.slice(key.length + 1)
        .trim();
    expect(value("SECURITY_CONTACT")).toBe("mailto:security@mozrewards.com");
    const expires = Date.parse(value("SECURITY_TXT_EXPIRES") ?? "");
    const daysLeft = (expires - Date.now()) / DAY_MS;
    expect(daysLeft, "days until SECURITY_TXT_EXPIRES lapses").toBeGreaterThanOrEqual(
      SECURITY_TXT_MIN_DAYS_LEFT,
    );
    expect(daysLeft, "RFC 9116: Expires at most a year ahead").toBeLessThanOrEqual(365);
  });
});
