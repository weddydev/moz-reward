import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { CARD_SIZES, type CardSize, type ShareCardInput } from "@/lib/share-cards";
import { colourTokens as c } from "@/styles/tokens";
import type { ReactNode } from "react";

/**
 * Share-card PNGs (P3-12; PRODUCT §11, DESIGN §3–4): reward unlocked, ingot filled and the monthly recap, at
 * 1080×1350 (portrait) and 1080×1920 (story), drawn with `next/og` (Satori + resvg, part of Next). The obsidian
 * panel and metal gold of the Molten reward card, Fraunces for the headline and numbers, Manrope for the rest.
 *
 * The input is `shareCardInput`'s whitelist (no name, phone, email, member ID, token or id) and its text holds only
 * characters the bundled fonts draw (`cardText`), so the renderer never fetches a fallback font or emoji image.
 * Bump `CARD_DESIGN_VERSION` (key.ts) whenever what this draws changes.
 */

/** `--metal` (tokens.css): 115deg, the same stops; the test compares them with the CSS. */
export const METAL =
  "linear-gradient(115deg, #6e4a0c 0%, #b9862a 16%, #ffe08a 32%, #fff6d6 40%, #e0ae3e 52%, #8e6417 68%, #f5cf6b 84%, #7c5510 100%)";

const FONT_FILES = {
  display: "Fraunces-Display.ttf",
  body: "Manrope-Medium.ttf",
  bold: "Manrope-ExtraBold.ttf",
} as const;

type Font = { name: string; data: ArrayBuffer; weight: 500 | 600 | 800; style: "normal" };
let fontCache: Font[] | null = null;

/** The brand fonts, read once from `assets/fonts` (the production image copies it to /app, the web's cwd). */
function cardFonts(): Font[] {
  if (fontCache) return fontCache;
  const dir = join(process.cwd(), "assets", "fonts");
  const read = (file: string): ArrayBuffer => {
    const buf = readFileSync(join(dir, file));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  };
  fontCache = [
    { name: "Fraunces", data: read(FONT_FILES.display), weight: 600, style: "normal" },
    { name: "Manrope", data: read(FONT_FILES.body), weight: 500, style: "normal" },
    { name: "Manrope", data: read(FONT_FILES.bold), weight: 800, style: "normal" },
  ];
  return fontCache;
}

const gb = (n: number): string => Math.round(n).toLocaleString("en-GB");

/** "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${gb(n)}th`;
  return `${gb(n)}${n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th"}`;
}

/** A headline size that keeps up to 120 characters inside the card (no clamp: every word is drawn). */
export function headlineSize(text: string, story: boolean): number {
  const n = text.length;
  const base = n <= 16 ? 132 : n <= 28 ? 108 : n <= 48 ? 88 : n <= 80 ? 70 : 56;
  return story ? Math.round(base * 1.08) : base;
}

/**
 * The ingot's gradient stops: `--gild-amber`, `--gild-sun`, `--gild-shine`, `--gild-satin`, `--metal`'s 68% stop,
 * then `--gild-satin` → `--gold-deep` (hex here: satori has no CSS variables; a test keeps them in tokens.css).
 */
export const INGOT_STOPS = {
  top: [
    [0, "#b9862a"],
    [0.35, "#ffe08a"],
    [0.5, "#fff6d6"],
    [0.7, "#e0ae3e"],
    [1, "#8e6417"],
  ],
  front: [
    [0, "#e0ae3e"],
    [1, "#7c5510"],
  ],
} as const satisfies Record<string, readonly (readonly [number, string])[]>;

/** The gold ingot (DESIGN §8.1's shape, flat): a narrow metal top face over a deeper front widening to the base. */
function IngotArt({ width }: { width: number }): ReactNode {
  const h = Math.round(width * 0.5);
  return (
    <svg width={width} height={h} viewBox="0 0 400 200">
      <defs>
        <linearGradient id="top" x1="0" y1="0" x2="1" y2="0.4">
          {INGOT_STOPS.top.map(([offset, color]) => (
            <stop key={offset} offset={String(offset)} stopColor={color} />
          ))}
        </linearGradient>
        <linearGradient id="front" x1="0" y1="0" x2="0" y2="1">
          {INGOT_STOPS.front.map(([offset, color]) => (
            <stop key={offset} offset={String(offset)} stopColor={color} />
          ))}
        </linearGradient>
      </defs>
      {/* P3-D close D2: the in-app Ingot's shape (components/ui/Ingot.tsx TOP_FACE + MOULD, scaled to 400 × 200): a
          narrow top face over a front that widens to the base. */}
      <path d="M102 40 L298 40 L316 63 L84 63 Z" fill="url(#top)" />
      <path d="M84 63 L316 63 L370 190 L30 190 Z" fill="url(#front)" />
      <path d="M102 40 L298 40" stroke="#fff6d6" strokeWidth="4" />
    </svg>
  );
}

/** A stat's number size: big for short numbers, smaller for long ones ("1,000,000" stays inside its tile). */
export const statSize = (value: string): number =>
  value.length <= 4 ? 92 : value.length <= 6 ? 72 : 48;

/** A tile's number box is as tall as the biggest number, so every tile's label sits on one line (design LOW). */
export const STAT_BOX_HEIGHT = Math.ceil(statSize("0") * 1.1);

/** One recap number: a tile of a row of three (portrait), or a full-width line of a column (story). */
function Stat({ value, label, wide }: { value: string; label: string; wide: boolean }): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: wide ? "row" : "column",
        alignItems: wide ? "center" : "flex-start",
        ...(wide ? {} : { flex: 1 }),
        padding: wide ? "32px 40px" : "36px 28px",
        borderRadius: 28,
        backgroundColor: c["obsidian-2"],
        border: `2px solid ${c.gold}`,
      }}
    >
      <div
        style={{
          display: "flex",
          // In a row of tiles a smaller number sits on the box's baseline, so the labels line up.
          ...(wide ? {} : { height: STAT_BOX_HEIGHT, alignItems: "flex-end" }),
          fontFamily: "Fraunces",
          fontSize: statSize(value),
          lineHeight: 1.1,
          color: c["gold-light"],
        }}
      >
        {value}
      </div>
      <div
        style={{
          display: "flex",
          ...(wide ? { marginLeft: 28 } : { marginTop: 8 }),
          fontSize: wide ? 36 : 30,
          fontWeight: 800,
          color: c["on-obsidian-2"],
        }}
      >
        {label}
      </div>
    </div>
  );
}

function Eyebrow({ children }: { children: string }): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        fontSize: 34,
        fontWeight: 800,
        letterSpacing: 6,
        textTransform: "uppercase",
        color: c.gold,
      }}
    >
      {children}
    </div>
  );
}

function Headline({ text, story }: { text: string; story: boolean }): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        marginTop: 28,
        fontFamily: "Fraunces",
        fontSize: headlineSize(text, story),
        lineHeight: 1.05,
        color: c["gold-light"],
      }}
    >
      {text}
    </div>
  );
}

function Sub({ children }: { children: string }): ReactNode {
  return (
    <div
      style={{
        display: "flex",
        marginTop: 28,
        fontSize: children.length > 48 ? 34 : 44,
        lineHeight: 1.25,
        color: c["on-obsidian"],
      }}
    >
      {children}
    </div>
  );
}

function body(input: ShareCardInput, story: boolean): ReactNode {
  switch (input.kind) {
    case "reward":
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          <IngotArt width={story ? 520 : 440} />
          <div style={{ display: "flex", marginTop: story ? 96 : 64 }}>
            <Eyebrow>Reward unlocked</Eyebrow>
          </div>
          <Headline text={input.rewardLabel} story={story} />
          <Sub>{`at ${input.shopName}`}</Sub>
        </div>
      );
    case "ingot":
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          <IngotArt width={story ? 600 : 520} />
          <div style={{ display: "flex", marginTop: story ? 96 : 64 }}>
            <Eyebrow>Ingot filled</Eyebrow>
          </div>
          <Headline text={`My ${ordinal(input.ingotNumber)} gold ingot`} story={story} />
          <Sub>{`at ${input.shopName}`}</Sub>
        </div>
      );
    case "recap":
      return (
        <div style={{ display: "flex", flexDirection: "column" }}>
          <Eyebrow>My month in gold</Eyebrow>
          <Headline text={input.monthLabel} story={false} />
          <div
            style={{
              display: "flex",
              flexDirection: story ? "column" : "row",
              gap: 24,
              marginTop: story ? 80 : 64,
            }}
          >
            <Stat
              value={gb(input.visits)}
              label={input.visits === 1 ? "visit" : "visits"}
              wide={story}
            />
            <Stat value={gb(input.gold)} label="gold earned" wide={story} />
            <Stat
              value={gb(input.ingots)}
              label={input.ingots === 1 ? "ingot filled" : "ingots filled"}
              wide={story}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", marginTop: story ? 80 : 56 }}>
            <div
              style={{ display: "flex", fontSize: 30, fontWeight: 800, color: c["on-obsidian-2"] }}
            >
              Favourite shop
            </div>
            <div
              style={{
                display: "flex",
                marginTop: 10,
                fontFamily: "Fraunces",
                fontSize: input.favouriteShopName.length > 40 ? 48 : 64,
                lineHeight: 1.1,
                color: c["gold-light"],
                // An unbroken long name wraps inside the card instead of running off it (QA Q5).
                width: "100%",
                wordBreak: "break-word",
              }}
            >
              {input.favouriteShopName}
            </div>
          </div>
        </div>
      );
  }
}

/** The card as Satori's element tree (exported for tests that read the drawn text). */
export function cardElement(input: ShareCardInput, size: CardSize): ReactNode {
  const story = size === "story";
  const pad = story ? 112 : 96;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: pad,
        fontFamily: "Manrope",
        fontWeight: 500,
        color: c["on-obsidian"],
        backgroundColor: c.obsidian,
        backgroundImage: `radial-gradient(circle at 78% 18%, rgba(255, 206, 74, 0.30), rgba(255, 206, 74, 0) 52%), linear-gradient(180deg, ${c["obsidian-2"]} 0%, ${c.obsidian} 70%)`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center" }}>
        <div
          style={{
            display: "flex",
            width: 56,
            height: 56,
            borderRadius: 999,
            backgroundImage: METAL,
          }}
        />
        <div
          style={{
            display: "flex",
            marginLeft: 20,
            fontSize: 40,
            fontWeight: 800,
            color: c["gold-light"],
          }}
        >
          Moz Rewards
        </div>
      </div>
      {body(input, story)}
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", height: 8, borderRadius: 999, backgroundImage: METAL }} />
        <div style={{ display: "flex", marginTop: 28, fontSize: 30, color: c["on-obsidian-2"] }}>
          Collected with Moz Rewards
        </div>
      </div>
    </div>
  );
}

/** The card as PNG bytes, exactly `CARD_SIZES[size]`. */
export async function renderCardPng(
  input: ShareCardInput,
  size: CardSize,
): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = CARD_SIZES[size];
  const res = new ImageResponse(cardElement(input, size) as React.ReactElement, {
    width,
    height,
    fonts: cardFonts(),
  });
  return new Uint8Array(await res.arrayBuffer());
}
