/**
 * The banner builder's six templates (P3-04 step C, plan §4; DECISIONS 4 Dec "P3-04 design"). Vector backgrounds
 * in the Molten palette (DESIGN §3, `src/styles/tokens.css`), drawn on the 1600 × 900 canvas. Each declares the
 * zone its text lives in (inside the safe area, on a calm part of the art), how the text sits in it, and the 2–3
 * text colours that read on it: `banner-templates.test.ts` renders every template and checks each colour against
 * every pixel of its zone at ≥ 4.5:1 (WCAG AA). Client-safe: the builder's preview draws the same SVG.
 */

export const BANNER_WIDTH = 1600;
export const BANNER_HEIGHT = 900;

export type Rect = { x: number; y: number; w: number; h: number };

/** Inset 96 px left/right and 90 px top/bottom (6 % / 10 %): no text ever outside it, whatever the surface. */
export const BANNER_SAFE: Rect = { x: 96, y: 90, w: 1600 - 2 * 96, h: 900 - 2 * 90 };

export type BannerColour = { id: string; label: string; hex: string };
export type BannerAnchor = "top" | "middle" | "bottom";
export type BannerAlign = "left" | "center" | "right";

export type BannerTemplate = {
  id: string;
  name: string;
  /** Light or dark art: the builder's tile and default colour follow it. */
  tone: "light" | "dark";
  zone: Rect;
  anchor: BannerAnchor;
  align: BannerAlign;
  colours: readonly BannerColour[];
  /** The art: SVG elements for a 1600 × 900 viewBox (no text, no external references). */
  art: string;
};

// Molten tokens (tokens.css): the art and the text colours use these values only.
const PEARL = "#fffcf5";
const IVORY = "#f8f1e1";
const CHAMPAGNE = "#efddb0";
const GOLD_DEEP = "#7c5510";
const GOLD = "#d2a033";
const GOLD_BRIGHT = "#ffce4a";
const GOLD_LIGHT = "#fbe7a6";
const EMBER = "#ff7b1c";
const OBSIDIAN = "#15100a";
const OBSIDIAN_2 = "#2a2014";
const INK = "#1a140a";
const INK_2 = "#5b4f3c";

const DARK_TEXT: readonly BannerColour[] = [
  { id: "pearl", label: "Pearl", hex: PEARL },
  { id: "gold-bright", label: "Bright gold", hex: GOLD_BRIGHT },
  { id: "gold-light", label: "Pale gold", hex: GOLD_LIGHT },
];
const LIGHT_TEXT: readonly BannerColour[] = [
  { id: "ink", label: "Ink", hex: INK },
  { id: "gold-deep", label: "Deep gold", hex: GOLD_DEEP },
  { id: "ink-2", label: "Cocoa", hex: INK_2 },
];

/** `--metal` (tokens.css, 115deg): the same stops, as an SVG gradient with the given id. */
const metal = (id: string, x1 = 0, y1 = 0, x2 = 1, y2 = 0.47): string =>
  `<linearGradient id="${id}" x1="${String(x1)}" y1="${String(y1)}" x2="${String(x2)}" y2="${String(y2)}">` +
  [
    [0, "#6e4a0c"],
    [0.16, "#b9862a"],
    [0.32, "#ffe08a"],
    [0.4, "#fff6d6"],
    [0.52, "#e0ae3e"],
    [0.68, "#8e6417"],
    [0.84, "#f5cf6b"],
    [1, "#7c5510"],
  ]
    .map(([o, c]) => `<stop offset="${String(o)}" stop-color="${String(c)}"/>`)
    .join("") +
  `</linearGradient>`;

/** A four-point sparkle centred on (x, y) with arm length `r`. */
const sparkle = (x: number, y: number, r: number, fill: string, opacity = 1): string => {
  const k = r * 0.18;
  return (
    `<path fill="${fill}" fill-opacity="${String(opacity)}" d="M${String(x)} ${String(y - r)}` +
    `Q${String(x + k)} ${String(y - k)} ${String(x + r)} ${String(y)}` +
    `Q${String(x + k)} ${String(y + k)} ${String(x)} ${String(y + r)}` +
    `Q${String(x - k)} ${String(y + k)} ${String(x - r)} ${String(y)}` +
    `Q${String(x - k)} ${String(y - k)} ${String(x)} ${String(y - r)}Z"/>`
  );
};

/** One gold bar seen from the front and above, its front face's bottom-left corner at (x, y). */
const ingot = (x: number, y: number, s = 1): string => {
  const p = (pts: [number, number][]) =>
    pts.map(([px, py]) => `${String(x + px * s)},${String(y + py * s)}`).join(" ");
  return (
    `<polygon points="${p([
      [0, 0],
      [400, 0],
      [356, -96],
      [44, -96],
    ])}" fill="url(#ingot-front)"/>` +
    `<polygon points="${p([
      [44, -96],
      [356, -96],
      [326, -150],
      [74, -150],
    ])}" fill="url(#ingot-top)"/>` +
    `<polygon points="${p([
      [74, -150],
      [326, -150],
      [356, -96],
      [44, -96],
    ])}" fill="none" stroke="${GOLD_LIGHT}" stroke-opacity="0.7" stroke-width="${String(3 * s)}"/>`
  );
};

const MOLTEN_ART = [
  `<defs>`,
  `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${OBSIDIAN_2}"/><stop offset="0.6" stop-color="${OBSIDIAN}"/></linearGradient>`,
  `<radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="1300" cy="720" r="560"><stop offset="0" stop-color="${EMBER}" stop-opacity="0.42"/><stop offset="0.55" stop-color="${EMBER}" stop-opacity="0.1"/><stop offset="1" stop-color="${EMBER}" stop-opacity="0"/></radialGradient>`,
  metal("pour", 0, 0, 1, 0.3),
  `<linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6d6" stop-opacity="0.9"/><stop offset="1" stop-color="#fff6d6" stop-opacity="0"/></linearGradient>`,
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  `<rect width="1600" height="900" fill="url(#glow)"/>`,
  // The stream falls from the top edge and spreads into a pool across the bottom right.
  `<path fill="url(#pour)" d="M1188 0H1322C1316 96 1338 182 1352 268C1368 372 1340 452 1356 540C1372 628 1440 676 1520 704C1560 718 1600 722 1600 722V900H1010C1040 860 1104 836 1168 820C1236 802 1262 760 1250 700C1236 628 1196 560 1196 470C1196 380 1220 300 1210 200C1204 130 1186 60 1188 0Z"/>`,
  `<path fill="url(#sheen)" d="M1232 0H1262C1258 110 1282 200 1290 290C1298 380 1272 450 1282 520C1262 450 1258 380 1262 300C1266 200 1240 110 1232 0Z"/>`,
  `<ellipse cx="1426" cy="842" rx="150" ry="22" fill="#fff6d6" fill-opacity="0.35"/>`,
  `<circle cx="1112" cy="868" r="14" fill="url(#pour)"/>`,
  `<circle cx="1478" cy="612" r="10" fill="${GOLD_BRIGHT}" fill-opacity="0.8"/>`,
  `<circle cx="1530" cy="560" r="6" fill="${GOLD_LIGHT}" fill-opacity="0.7"/>`,
].join("");

const VAULT_ART = [
  `<defs>`,
  `<radialGradient id="bg" gradientUnits="userSpaceOnUse" cx="1190" cy="450" r="1000"><stop offset="0" stop-color="#3a2b17"/><stop offset="0.45" stop-color="${OBSIDIAN_2}"/><stop offset="1" stop-color="${OBSIDIAN}"/></radialGradient>`,
  `<radialGradient id="door" gradientUnits="userSpaceOnUse" cx="1150" cy="400" r="320"><stop offset="0" stop-color="#4a3413"/><stop offset="1" stop-color="${OBSIDIAN}"/></radialGradient>`,
  metal("ring"),
  metal("hub", 0, 0, 1, 1),
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  `<circle cx="1190" cy="450" r="352" fill="${OBSIDIAN}" fill-opacity="0.6"/>`,
  `<circle cx="1190" cy="450" r="318" fill="url(#door)" stroke="url(#ring)" stroke-width="36"/>`,
  `<circle cx="1190" cy="450" r="258" fill="none" stroke="${GOLD}" stroke-opacity="0.55" stroke-width="4" stroke-dasharray="6 14"/>`,
  ...Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6;
    const x = Math.round(1190 + 290 * Math.cos(a));
    const y = Math.round(450 + 290 * Math.sin(a));
    return `<circle cx="${String(x)}" cy="${String(y)}" r="11" fill="url(#hub)"/>`;
  }),
  ...[0, 120, 240].map((deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    const x = Math.round(1190 + 176 * Math.cos(a));
    const y = Math.round(450 + 176 * Math.sin(a));
    return (
      `<line x1="1190" y1="450" x2="${String(x)}" y2="${String(y)}" stroke="url(#ring)" stroke-width="24" stroke-linecap="round"/>` +
      `<circle cx="${String(x)}" cy="${String(y)}" r="26" fill="url(#hub)"/>`
    );
  }),
  `<circle cx="1190" cy="450" r="64" fill="url(#hub)" stroke="${OBSIDIAN}" stroke-opacity="0.5" stroke-width="6"/>`,
  `<circle cx="1190" cy="450" r="22" fill="${OBSIDIAN_2}"/>`,
].join("");

const INGOT_ART = [
  `<defs>`,
  `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PEARL}"/><stop offset="1" stop-color="${IVORY}"/></linearGradient>`,
  metal("ingot-front", 0, 0, 1, 0.3),
  `<linearGradient id="ingot-top" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f5cf6b"/><stop offset="0.5" stop-color="#fff6d6"/><stop offset="1" stop-color="#e0ae3e"/></linearGradient>`,
  `<clipPath id="band"><polygon points="1040,0 1600,0 1600,900 760,900"/></clipPath>`,
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  `<g clip-path="url(#band)">`,
  `<rect width="1600" height="900" fill="${CHAMPAGNE}" fill-opacity="0.55"/>`,
  ...Array.from({ length: 9 }, (_, i) => {
    const x = 700 + i * 120;
    return `<polygon points="${String(x)},900 ${String(x + 44)},900 ${String(x + 44 + 420)},0 ${String(x + 420)},0" fill="${GOLD_LIGHT}" fill-opacity="${i % 2 ? "0.9" : "0.55"}"/>`;
  }),
  `</g>`,
  `<polygon points="1040,0 1048,0 768,900 760,900" fill="${GOLD}" fill-opacity="0.8"/>`,
  `<ellipse cx="1300" cy="812" rx="330" ry="26" fill="${GOLD_DEEP}" fill-opacity="0.18"/>`,
  ingot(1060, 800),
  ingot(1420, 800, 0.95),
  ingot(1240, 650, 0.95),
].join("");

const CROWN_ART = [
  `<defs>`,
  `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${IVORY}"/><stop offset="0.45" stop-color="${PEARL}"/><stop offset="1" stop-color="${PEARL}"/></linearGradient>`,
  `<radialGradient id="halo" gradientUnits="userSpaceOnUse" cx="800" cy="210" r="330"><stop offset="0" stop-color="${GOLD_LIGHT}" stop-opacity="0.95"/><stop offset="1" stop-color="${GOLD_LIGHT}" stop-opacity="0"/></radialGradient>`,
  metal("crown", 0, 0, 1, 0.35),
  metal("rule"),
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  `<rect width="1600" height="900" fill="url(#halo)"/>`,
  ...Array.from({ length: 11 }, (_, i) => {
    const a = ((200 + i * 14) * Math.PI) / 180;
    const x = Math.round(800 + 300 * Math.cos(a));
    const y = Math.round(250 + 300 * Math.sin(a));
    const x0 = Math.round(800 + 150 * Math.cos(a));
    const y0 = Math.round(250 + 150 * Math.sin(a));
    return `<line x1="${String(x0)}" y1="${String(y0)}" x2="${String(x)}" y2="${String(y)}" stroke="${GOLD}" stroke-opacity="0.45" stroke-width="4" stroke-linecap="round"/>`;
  }),
  `<path fill="url(#crown)" d="M660 300L640 150L720 222L800 118L880 222L960 150L940 300Z"/>`,
  `<rect x="652" y="292" width="296" height="34" rx="8" fill="url(#crown)"/>`,
  `<circle cx="640" cy="146" r="16" fill="url(#crown)"/><circle cx="800" cy="112" r="18" fill="url(#crown)"/><circle cx="960" cy="146" r="16" fill="url(#crown)"/>`,
  `<circle cx="800" cy="309" r="9" fill="${GOLD_DEEP}" fill-opacity="0.7"/><circle cx="730" cy="309" r="6" fill="${GOLD_DEEP}" fill-opacity="0.5"/><circle cx="870" cy="309" r="6" fill="${GOLD_DEEP}" fill-opacity="0.5"/>`,
  `<rect x="96" y="838" width="1408" height="4" rx="2" fill="url(#rule)"/>`,
].join("");

const SPARKLE_ART = [
  `<defs>`,
  `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a3413"/><stop offset="0.5" stop-color="${OBSIDIAN_2}"/><stop offset="1" stop-color="${OBSIDIAN}"/></linearGradient>`,
  metal("frame"),
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  `<rect x="40" y="40" width="1520" height="820" rx="28" fill="none" stroke="url(#frame)" stroke-width="4"/>`,
  `<rect x="58" y="58" width="1484" height="784" rx="18" fill="none" stroke="${GOLD}" stroke-opacity="0.35" stroke-width="2"/>`,
  sparkle(150, 160, 46, GOLD_BRIGHT),
  sparkle(226, 112, 18, GOLD_LIGHT, 0.8),
  sparkle(1452, 748, 52, GOLD_BRIGHT),
  sparkle(1372, 800, 20, GOLD_LIGHT, 0.8),
  sparkle(1470, 150, 26, GOLD_LIGHT, 0.7),
  sparkle(136, 760, 24, GOLD_LIGHT, 0.7),
  sparkle(800, 106, 14, GOLD_BRIGHT, 0.8),
  sparkle(800, 800, 14, GOLD_BRIGHT, 0.8),
  `<circle cx="1530" cy="430" r="5" fill="${GOLD_LIGHT}" fill-opacity="0.7"/><circle cx="70" cy="460" r="5" fill="${GOLD_LIGHT}" fill-opacity="0.7"/>`,
  `<circle cx="300" cy="820" r="4" fill="${GOLD_LIGHT}" fill-opacity="0.6"/><circle cx="1300" cy="84" r="4" fill="${GOLD_LIGHT}" fill-opacity="0.6"/>`,
].join("");

const RIBBON_ART = [
  `<defs>`,
  `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${PEARL}"/><stop offset="1" stop-color="${IVORY}"/></linearGradient>`,
  metal("ribbon", 0, 0, 1, 0.2),
  `<linearGradient id="ribbon-back" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${GOLD_DEEP}"/><stop offset="1" stop-color="#8e6417"/></linearGradient>`,
  `</defs>`,
  `<rect width="1600" height="900" fill="url(#bg)"/>`,
  // A wide gold ribbon sweeps up from the bottom left and off the right edge, a pale one beneath it.
  `<path fill="${CHAMPAGNE}" d="M0 812C360 742 700 830 1020 770C1240 728 1420 610 1600 520V600C1420 690 1250 806 1020 846C700 902 360 826 0 880Z"/>`,
  `<path fill="url(#ribbon)" d="M0 744C380 660 720 760 1040 690C1260 642 1440 520 1600 420V528C1440 624 1262 742 1040 788C720 852 380 760 0 830Z"/>`,
  `<path fill="none" stroke="#fff6d6" stroke-opacity="0.7" stroke-width="4" d="M0 760C380 676 720 776 1040 706C1260 658 1440 536 1600 436"/>`,
  // A rosette on the ribbon.
  `<path fill="url(#ribbon-back)" d="M1318 642L1290 800L1340 772L1370 818L1388 650Z"/>`,
  `<circle cx="1352" cy="606" r="78" fill="url(#ribbon)" stroke="${GOLD_DEEP}" stroke-width="5"/>`,
  `<circle cx="1352" cy="606" r="56" fill="none" stroke="#fff6d6" stroke-opacity="0.8" stroke-width="3" stroke-dasharray="4 8"/>`,
  sparkle(1352, 606, 26, "#fff6d6", 0.95),
].join("");

export const BANNER_TEMPLATES = [
  {
    id: "molten",
    name: "Molten pour",
    tone: "dark",
    zone: { x: 96, y: 90, w: 860, h: 720 },
    anchor: "middle",
    align: "left",
    colours: DARK_TEXT,
    art: MOLTEN_ART,
  },
  {
    id: "vault",
    name: "Vault",
    tone: "dark",
    zone: { x: 96, y: 90, w: 700, h: 720 },
    anchor: "middle",
    align: "left",
    colours: DARK_TEXT,
    art: VAULT_ART,
  },
  {
    id: "ingot",
    name: "Gold bars",
    tone: "light",
    zone: { x: 96, y: 90, w: 680, h: 720 },
    anchor: "middle",
    align: "left",
    colours: LIGHT_TEXT,
    art: INGOT_ART,
  },
  {
    id: "crown",
    name: "Crown",
    tone: "light",
    zone: { x: 96, y: 372, w: 1408, h: 420 },
    anchor: "middle",
    align: "center",
    colours: LIGHT_TEXT,
    art: CROWN_ART,
  },
  {
    id: "sparkle",
    name: "Sparkle",
    tone: "dark",
    zone: { x: 260, y: 170, w: 1080, h: 560 },
    anchor: "middle",
    align: "center",
    colours: DARK_TEXT,
    art: SPARKLE_ART,
  },
  {
    id: "ribbon",
    name: "Ribbon",
    tone: "light",
    zone: { x: 96, y: 90, w: 1160, h: 500 },
    anchor: "top",
    align: "left",
    colours: LIGHT_TEXT,
    art: RIBBON_ART,
  },
] as const satisfies readonly BannerTemplate[];

export type BannerTemplateId = (typeof BANNER_TEMPLATES)[number]["id"];
export const BANNER_TEMPLATE_IDS = BANNER_TEMPLATES.map((t) => t.id) as [
  BannerTemplateId,
  ...BannerTemplateId[],
];

export function bannerTemplate(id: BannerTemplateId): BannerTemplate {
  const t = BANNER_TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`unknown banner template ${id}`);
  return t;
}
