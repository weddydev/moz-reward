import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_SIZES, type CardSize, type ShareCardKind, shareCardInput } from "@/lib/share-cards";
import {
  headlineSize,
  INGOT_STOPS,
  METAL,
  ordinal,
  renderCardPng,
  STAT_BOX_HEIGHT,
  statSize,
} from "./render";

/** Width and height from a PNG's IHDR chunk (bytes 16–23, big-endian), after checking the signature. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(new TextDecoder().decode(png.slice(12, 16))).toBe("IHDR");
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

const SOURCES: Record<ShareCardKind, unknown> = {
  reward: { shopName: "Brew & Bloom Café, Camden", label: "Free coffee & cake" },
  ingot: { shopName: "Brew & Bloom Café, Camden", ingotNumber: 3 },
  recap: {
    month: "2026-11",
    visits: 12,
    gold: 860,
    ingots: 2,
    favouriteShopName: "Brew & Bloom Café, Camden",
  },
};

/** URLs fetched over the network (the renderer loads its own wasm from `data:` URLs, which never leave the process). */
const networkFetches = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls
    .map(([arg]) => (arg instanceof Request ? arg.url : String(arg)))
    .filter((url) => !url.startsWith("data:"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[P3-12] share cards: rendered PNGs", () => {
  const cases = (["reward", "ingot", "recap"] as const).flatMap((kind) =>
    (["portrait", "story"] as const).map((size) => [kind, size] as [ShareCardKind, CardSize]),
  );

  it.each(cases)(
    "%s card at %s is a PNG of exactly the size's pixels, drawn without any network fetch",
    async (kind, size) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const png = await renderCardPng(shareCardInput(kind, SOURCES[kind]), size);
      expect(pngSize(png)).toEqual(CARD_SIZES[size]);
      expect(png.byteLength).toBeGreaterThan(10_000);
      expect(networkFetches(fetchSpy)).toEqual([]);
      // `SHARE_CARD_OUT=<dir>` keeps the files for the Verify step (cards opened and inspected).
      const out = process.env.SHARE_CARD_OUT;
      if (out) writeFileSync(join(out, `${kind}-${size}.png`), png);
    },
    20_000,
  );

  it("[P3-14] a recap with an unbroken long shop name and numbers of mixed lengths renders (QA Q5, design LOW)", async () => {
    const input = shareCardInput("recap", {
      ...(SOURCES.recap as object),
      visits: 3,
      gold: 1_000_000,
      ingots: 12,
      favouriteShopName: "Supercalifragilisticexpialidociouscoffeehouseandbakery",
    });
    for (const size of ["portrait", "story"] as const) {
      const png = await renderCardPng(input, size);
      expect(pngSize(png)).toEqual(CARD_SIZES[size]);
      const out = process.env.SHARE_CARD_OUT;
      if (out) writeFileSync(join(out, `recap-long-${size}.png`), png);
    }
  }, 20_000);

  it("the longest text (120 characters) and an emoji-only name still render without a fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const long = shareCardInput("reward", {
      shopName: "Very long shop name ".repeat(6).slice(0, 120),
      label: "Two free pastries and a large coffee ".repeat(4).slice(0, 120),
    });
    const emoji = shareCardInput("recap", {
      ...(SOURCES.recap as object),
      gold: 1_000_000,
      favouriteShopName: "☕🍰",
    });
    expect(pngSize(await renderCardPng(long, "portrait"))).toEqual(CARD_SIZES.portrait);
    const emojiPng = await renderCardPng(emoji, "story");
    expect(pngSize(emojiPng)).toEqual(CARD_SIZES.story);
    expect(pngSize(await renderCardPng(emoji, "portrait"))).toEqual(CARD_SIZES.portrait);
    const out = process.env.SHARE_CARD_OUT;
    if (out) {
      writeFileSync(join(out, "reward-long-portrait.png"), await renderCardPng(long, "portrait"));
      writeFileSync(join(out, "recap-big-portrait.png"), await renderCardPng(emoji, "portrait"));
    }
    expect(networkFetches(fetchSpy)).toEqual([]);
  }, 20_000);
});

describe("[P3-12] share cards: drawing helpers", () => {
  it.each([
    [1, "1st"],
    [2, "2nd"],
    [3, "3rd"],
    [4, "4th"],
    [11, "11th"],
    [12, "12th"],
    [13, "13th"],
    [21, "21st"],
    [22, "22nd"],
    [101, "101st"],
    [111, "111th"],
    [1002, "1,002nd"],
  ])("ordinal(%i) = %s", (n, text) => {
    expect(ordinal(n)).toBe(text);
  });

  it("headlines shrink as text grows, a little larger on stories", () => {
    const sizes = [10, 20, 40, 70, 120].map((n) => headlineSize("x".repeat(n), false));
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
    expect(headlineSize("Free coffee", true)).toBeGreaterThan(headlineSize("Free coffee", false));
  });

  it("[P3-14] the number box fits the biggest number, so shrunk numbers keep the labels on one line", () => {
    expect(STAT_BOX_HEIGHT).toBeGreaterThanOrEqual(statSize("0") * 1.1);
    for (const v of ["3", "12,345", "1,000,000"])
      expect(statSize(v) * 1.1).toBeLessThanOrEqual(STAT_BOX_HEIGHT);
  });

  it("stat numbers shrink so a long one stays inside its tile", () => {
    expect(statSize("12")).toBe(92);
    expect(statSize("12,345")).toBe(72);
    expect(statSize("1,000,000")).toBe(48);
  });

  it("[P3-14] every ingot gradient stop is a colour tokens.css defines (no hex drift; design LOW)", () => {
    const css = readFileSync(join(process.cwd(), "src/styles/tokens.css"), "utf8").toLowerCase();
    for (const [, color] of [...INGOT_STOPS.top, ...INGOT_STOPS.front])
      expect(css, `${color} in tokens.css`).toContain(color.toLowerCase());
  });

  it("the metal gradient is tokens.css's --metal", () => {
    const css = readFileSync(join(process.cwd(), "src/styles/tokens.css"), "utf8");
    const block = /--metal:\s*linear-gradient\(([\s\S]*?)\);/.exec(css)?.[1] ?? "";
    const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
    expect(norm(METAL)).toBe(norm(`linear-gradient(${block.trim()})`));
  });
});
