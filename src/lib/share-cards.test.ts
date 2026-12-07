import { describe, expect, it, vi } from "vitest";
import {
  canonicalCardInput,
  cardText,
  CARD_SIZES,
  cardFileName,
  chooseShareMethod,
  isShareCancel,
  parseCardKind,
  parseCardSize,
  recapMonthLabel,
  SHARE_CARD_KINDS,
  shareCardInput,
} from "./share-cards";

/** What a sloppy caller might hand over: the reward row joined to the customer's profile and membership. */
const rewardSource = {
  id: "8d6c3c5e-1b7e-4f0e-9a51-6a2f1c0b9e11",
  membershipId: "5b1e2a8c-0f9d-4a7b-8c3e-2d4f6a8b0c1e",
  shopId: "a3c9e1f2-4b6d-4e8a-9c0b-1d2e3f4a5b6c",
  shopName: "Brew & Bloom Café, Camden",
  label: "Free coffee & cake",
  ingotNumber: 3,
  kind: "main",
  memberId: "K7Q42M",
  phone: "+447700900123",
  email: "aisha@example.com",
  fullName: "Aisha Khan",
  token: `tok_${"x".repeat(24)}`,
  codeHash: "f00d",
};

const recapSource = {
  month: "2026-11",
  visits: 5,
  gold: 325,
  ingots: 1,
  favouriteShopId: "a3c9e1f2-4b6d-4e8a-9c0b-1d2e3f4a5b6c",
  favouriteShopName: "Brew & Bloom Café, Camden",
  memberId: "K7Q42M",
  phone: "07700 900123",
  email: "aisha@example.com",
};

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(?:\+44|\b0)7\d{3}\s?\d{6}\b/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Every string and key in the render input, flattened, for the "never in the input" checks. */
const flat = (v: unknown): string => JSON.stringify(v);

describe("[P3-12] share cards: the render input holds no personal data (SECURITY §7)", () => {
  it.each(["reward", "ingot", "recap"] as const)(
    "%s card input has no phone, email, member ID, token or id",
    (kind) => {
      const input = shareCardInput(kind, kind === "recap" ? recapSource : rewardSource);
      const text = flat(input);
      expect(text).not.toMatch(EMAIL_RE);
      expect(text).not.toMatch(PHONE_RE);
      expect(text).not.toMatch(UUID_RE);
      expect(text).not.toContain("K7Q42M");
      expect(text).not.toContain("K7Q-42M");
      expect(text).not.toContain("tok_");
      expect(text).not.toContain("Aisha");
      for (const key of [
        "memberId",
        "phone",
        "email",
        "token",
        "codeHash",
        "membershipId",
        "fullName",
        "id",
      ]) {
        expect(Object.keys(input)).not.toContain(key);
      }
    },
  );

  it("keeps exactly the whitelisted fields per kind", () => {
    expect(shareCardInput("reward", rewardSource)).toEqual({
      kind: "reward",
      shopName: "Brew & Bloom Café, Camden",
      rewardLabel: "Free coffee & cake",
    });
    expect(shareCardInput("ingot", rewardSource)).toEqual({
      kind: "ingot",
      shopName: "Brew & Bloom Café, Camden",
      ingotNumber: 3,
    });
    expect(shareCardInput("recap", recapSource)).toEqual({
      kind: "recap",
      monthLabel: "November 2026",
      visits: 5,
      gold: 325,
      ingots: 1,
      favouriteShopName: "Brew & Bloom Café, Camden",
    });
  });

  it("refuses a source missing a field or with a bad value (programming error, never a blank card)", () => {
    expect(() => shareCardInput("reward", { ...rewardSource, label: "" })).toThrow();
    expect(() => shareCardInput("ingot", { ...rewardSource, ingotNumber: 0 })).toThrow();
    expect(() => shareCardInput("recap", { ...recapSource, visits: 0 })).toThrow();
    expect(() => shareCardInput("recap", { ...recapSource, month: "2026-13" })).toThrow();
    expect(() =>
      shareCardInput("reward", { ...rewardSource, shopName: "x".repeat(121) }),
    ).toThrow();
  });

  it("trims names and keeps text as text (markup is not interpreted; undrawable emoji and RTL left out)", () => {
    const input = shareCardInput("reward", {
      ...rewardSource,
      shopName: "  Café ☕ مقهى <b>  ",
      label: "<script>x</script>",
    });
    expect(input).toMatchObject({
      shopName: "Café <b>",
      rewardLabel: "<script>x</script>",
    });
  });
});

describe("[P3-12] share cards: sizes, names and the canonical form (cache key input)", () => {
  it("sizes are exactly 1080×1350 (portrait) and 1080×1920 (story)", () => {
    expect(CARD_SIZES).toEqual({
      portrait: { width: 1080, height: 1350 },
      story: { width: 1080, height: 1920 },
    });
    expect(SHARE_CARD_KINDS).toEqual(["reward", "ingot", "recap"]);
  });

  it("parses kind and size from a URL, refusing anything else", () => {
    expect(parseCardKind("recap")).toBe("recap");
    expect(parseCardKind("Recap")).toBeNull();
    expect(parseCardKind("__proto__")).toBeNull();
    expect(parseCardSize("story")).toBe("story");
    expect(parseCardSize(null)).toBe("portrait");
    expect(parseCardSize("square")).toBeNull();
  });

  it("canonical form is the same whatever the key order, and changes with any value", () => {
    const a = canonicalCardInput({ kind: "ingot", shopName: "A", ingotNumber: 2 });
    const b = canonicalCardInput({ ingotNumber: 2, shopName: "A", kind: "ingot" });
    expect(a).toBe(b);
    expect(canonicalCardInput({ kind: "ingot", shopName: "A", ingotNumber: 3 })).not.toBe(a);
    expect(canonicalCardInput({ kind: "ingot", shopName: "B", ingotNumber: 2 })).not.toBe(a);
  });

  it("file names say what the card is, nothing personal", () => {
    expect(cardFileName("recap", "story")).toBe("moz-rewards-recap-story.png");
    expect(cardFileName("reward", "portrait")).toBe("moz-rewards-reward-portrait.png");
  });

  it("recap month label is UK style", () => {
    expect(recapMonthLabel("2026-03")).toBe("March 2026");
    expect(recapMonthLabel("2027-01")).toBe("January 2027");
  });
});

describe("[P3-12] share cards: Web Share with files, else download (DESIGN §11)", () => {
  const file = new File([new Uint8Array([1])], "card.png", { type: "image/png" });

  it("shares when the browser can share these files", () => {
    const canShare = vi.fn(() => true);
    expect(chooseShareMethod({ share: () => Promise.resolve(), canShare }, [file])).toBe("share");
    expect(canShare).toHaveBeenCalledWith({ files: [file] });
  });

  it("downloads when canShare says no, is missing, or share is missing", () => {
    expect(
      chooseShareMethod({ share: () => Promise.resolve(), canShare: () => false }, [file]),
    ).toBe("download");
    expect(chooseShareMethod({ share: () => Promise.resolve() }, [file])).toBe("download");
    expect(chooseShareMethod({ canShare: () => true }, [file])).toBe("download");
    expect(chooseShareMethod(undefined, [file])).toBe("download");
  });

  it("downloads when canShare throws (older engines throw on unknown members)", () => {
    const canShare = (): boolean => {
      throw new TypeError("nope");
    };
    expect(chooseShareMethod({ share: () => Promise.resolve(), canShare }, [file])).toBe(
      "download",
    );
  });

  it("a user cancelling the share sheet is an AbortError: no error, no fallback", () => {
    expect(isShareCancel(new DOMException("cancelled", "AbortError"))).toBe(true);
    expect(isShareCancel(new DOMException("denied", "NotAllowedError"))).toBe(false);
    expect(isShareCancel(new Error("boom"))).toBe(false);
    expect(isShareCancel("AbortError")).toBe(false);
  });
});

describe("[P3-12] share cards: text is only what the bundled fonts draw (no fallback fetch)", () => {
  it.each([
    ["Brew & Bloom Café", "Brew & Bloom Café"],
    ["  Bánh  mì\tco. ", "Bánh mì co."],
    ["Costa ☕ Coffee", "Costa Coffee"],
    ["寿司 Sushi 🍣", "Sushi"],
    ["Anna’s “best” — £5 off…", "Anna’s “best” — £5 off…"],
    ["Cafe\u0301", "Café"],
  ])("%j → %j", (raw, drawn) => {
    expect(cardText(raw, "x")).toBe(drawn);
  });

  it("falls back when nothing drawable is left", () => {
    expect(cardText("☕🍰", "a Moz Rewards shop")).toBe("a Moz Rewards shop");
    expect(shareCardInput("reward", { shopName: "寿司", label: "🍣🍣" })).toEqual({
      kind: "reward",
      shopName: "a Moz Rewards shop",
      rewardLabel: "A reward",
    });
  });

  it("an emoji in a shop name changes neither the card nor its canonical form", () => {
    const a = shareCardInput("ingot", { shopName: "Costa Coffee", ingotNumber: 2 });
    const b = shareCardInput("ingot", { shopName: "Costa ☕ Coffee", ingotNumber: 2 });
    expect(canonicalCardInput(b)).toBe(canonicalCardInput(a));
  });
});
