import { describe, expect, it } from "vitest";
import {
  COUNTRY_CODE_NEEDED,
  DEMO_MOBILE_ONLY,
  mobileFieldCopy,
  mobileRefusalMessage,
  UK_MOBILE_ONLY,
} from "./mobile-copy";

describe("[DI-02] what the mobile field says", () => {
  it("UK only (demo mode off): exactly the words before DI-02, whatever the reason", () => {
    expect(UK_MOBILE_ONLY).toBe(
      "Please enter a UK mobile number, like 07400 123456. We can't take numbers from other countries yet.",
    );
    expect(mobileRefusalMessage("not-mobile", ["GB"])).toBe(UK_MOBILE_ONLY);
    expect(mobileRefusalMessage("country-code", ["GB"])).toBe(UK_MOBILE_ONLY);
    expect(mobileFieldCopy(null)).toEqual({
      label: "UK mobile number",
      empty: "Please enter your UK mobile number.",
      codeHint: null,
    });
  });

  it("the four countries: names them, or asks for the country code", () => {
    const all = ["GB", "SA", "IN", "PK"] as const;
    expect(mobileRefusalMessage("not-mobile", all)).toBe(DEMO_MOBILE_ONLY);
    expect(mobileRefusalMessage("country-code", all)).toBe(COUNTRY_CODE_NEEDED);
    // [IC-1] A country that is off is not named.
    const two = ["GB", "PK"] as const;
    expect(mobileRefusalMessage("not-mobile", two)).toBe(
      "Enter a mobile number from the UK or Pakistan.",
    );
    expect(mobileRefusalMessage("country-code", two)).toBe(
      "Include your country code (+44 or +92), so we know which country your number is from.",
    );
    expect(mobileFieldCopy("Saudi Arabia")).toEqual({
      label: "Mobile number",
      empty: "Please enter your mobile number.",
      codeHint: "Include your country code if your number isn't from Saudi Arabia.",
    });
  });
});
