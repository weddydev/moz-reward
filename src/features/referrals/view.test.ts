import { describe, expect, it } from "vitest";
import { REFERRAL_BONUS_MAX } from "@/lib/referral-invite";
import { inviteBonusLine, inviteShareText, parseBonusField } from "./view";

describe("[P3-11] invite card copy", () => {
  it("says what both people get and when", () => {
    expect(inviteBonusLine(50)).toBe(
      "You and your friend each get 50 gold when their first visit is approved.",
    );
    expect(inviteBonusLine(1000)).toBe(
      "You and your friend each get 1,000 gold when their first visit is approved.",
    );
  });

  it("shares a short invitation naming the shop and the bonus", () => {
    expect(inviteShareText("Corner Café", 50)).toBe(
      "Join me at Corner Café on Moz Rewards: we each get 50 gold after your first visit.",
    );
  });
});

describe("[P3-11] referral settings field", () => {
  it("off sends null whatever is typed", () => {
    expect(parseBonusField(false, "")).toEqual({ ok: true, bonusGold: null });
    expect(parseBonusField(false, "abc")).toEqual({ ok: true, bonusGold: null });
  });

  it("on takes a whole number of gold from 1 to 1,000", () => {
    expect(parseBonusField(true, "50")).toEqual({ ok: true, bonusGold: 50 });
    expect(parseBonusField(true, " 1 ")).toEqual({ ok: true, bonusGold: 1 });
    expect(parseBonusField(true, String(REFERRAL_BONUS_MAX))).toEqual({
      ok: true,
      bonusGold: REFERRAL_BONUS_MAX,
    });
  });

  it("on refuses empty, zero, too much, decimals and text", () => {
    for (const text of ["", "0", "1001", "2.5", "1e2", "ten", "-5"])
      expect(parseBonusField(true, text).ok, text).toBe(false);
    const bad = parseBonusField(true, "");
    expect(!bad.ok && bad.message).toBe(
      "Enter a whole number of gold from 1 to 1000, or turn referrals off.",
    );
  });
});
