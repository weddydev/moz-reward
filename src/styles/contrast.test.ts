import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BODY,
  colourLabel,
  contrast,
  CONTRAST_PAIRS,
  contrastResults,
  LARGE_OR_UI,
  parseHex,
  resolveColour,
} from "./contrast";

const css = readFileSync(join(__dirname, "tokens.css"), "utf8");
const molten = readFileSync(join(__dirname, "molten.css"), "utf8");
/** First declaration of each token with a 6-digit hex value (later ones are theme overrides). */
const declared = new Map<string, string>();
for (const [, name = "", hex = ""] of css.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g))
  if (!declared.has(name)) declared.set(name, hex);
const token = (name: string): string => {
  const hex = declared.get(name);
  if (!hex) throw new Error(`token --${name} not found`);
  return hex;
};

describe("[P0-08] contrast maths (WCAG 2.2)", () => {
  it("black on white is 21:1, a colour on itself 1:1", () => {
    expect(contrast(parseHex("#000000"), parseHex("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrast(parseHex("#8a6a1f"), parseHex("#8a6a1f"))).toBeCloseTo(1, 5);
  });

  it("mixes two tokens like color-mix(in srgb)", () => {
    const mixed = resolveColour({ mix: ["a", 25, "b"] }, (t) =>
      t === "a" ? "#000000" : "#ffffff",
    );
    expect(mixed.map(Math.round)).toEqual([191, 191, 191]);
  });

  it("reads the 3-digit form the production CSS minifier writes (#ffffff → #fff)", () => {
    expect(parseHex("#fff")).toEqual(parseHex("#ffffff"));
    expect(parseHex("#1AB")).toEqual(parseHex("#11aabb"));
    expect(parseHex(" #FBF8F1 ")).toEqual([251, 248, 241]);
  });

  it("refuses anything that is not a 3- or 6-digit hex colour", () => {
    expect(() => parseHex("rgb(0,0,0)")).toThrow(/hex/);
    expect(() => parseHex("#ffff")).toThrow(/hex/);
    expect(() => parseHex("#ffffff80")).toThrow(/hex/);
  });
});

describe("[P5-09] text on gradients and moving light (C-319)", () => {
  /** Every colour stop of a gradient token: contrast with the lightest or darkest stop bounds the whole fill. */
  const stops = (name: string): string[] => {
    const value = css.split(`--${name}: `)[1]?.split(";")[0] ?? "";
    return value.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) ?? [];
  };

  it.each([
    ["obsidian-2", "liquid-blob", 4],
    ["on-danger", "molten-danger-flow", 5],
  ])("%s is at least 4.5:1 on every stop of %s", (fg, gradient, count) => {
    const text = parseHex(fg === "on-danger" ? token("surface") : token(fg));
    const found = stops(gradient);
    expect(found).toHaveLength(count);
    for (const stop of found)
      expect(contrast(text, parseHex(stop)), stop).toBeGreaterThanOrEqual(BODY);
  });

  it("every destructive button is filled by that flow alone, at rest and on hover", () => {
    const rules = [...molten.matchAll(/([^{}]*\.m-btn-destructive[^{}]*)\{([^}]*)\}/g)];
    const fills = rules.flatMap(([, selector = "", body = ""]) =>
      [...body.matchAll(/background(?:-color|-image)?:\s*([^;]+);/g)].map((m) => [
        selector.split("*/").pop()?.trim(),
        m[1],
      ]),
    );
    expect(fills).toEqual([
      [".m-btn-destructive", "var(--danger)"],
      [".m-btn-destructive::before", "var(--molten-danger-flow)"],
    ]);
    expect(contrast(parseHex(token("surface")), parseHex(token("danger")))).toBeGreaterThanOrEqual(
      BODY,
    );
  });

  it("ink-2 is at least 4.5:1 on the vault's darkest ground", () => {
    expect(contrast(parseHex(token("ink-2")), parseHex(token("champagne")))).toBeGreaterThanOrEqual(
      BODY,
    );
  });

  it("on-obsidian-3 is at least 4.5:1 where the Wallet total's turning light is brightest", () => {
    // `.m-total::before`: rgba(255, 206, 74, .35) = --gold-bright at 35% over --obsidian.
    const lit = resolveColour({ mix: ["gold-bright", 35, "obsidian"] }, token);
    expect(contrast(parseHex(token("on-obsidian-3")), lit)).toBeGreaterThanOrEqual(BODY);
  });

  it("[P5-14] the Wallet's gold total rests on the light part of its metal under reduced motion", () => {
    const rest = /html:root\.rm \.m-t-num \{([^}]*)\}/.exec(molten)?.[1] ?? "";
    const size = Number(/background-size: ([\d.]+)% 100%/.exec(rest)?.[1] ?? 200) / 100;
    const place = Number(/background-position: ([\d.]+)% 0/.exec(rest)?.[1] ?? 0) / 100;
    const metal = [
      ...(css.split("--metal-text: ")[1]?.split(";")[0] ?? "").matchAll(/(#[0-9a-f]{6}) (\d+)%/gi),
    ].map(([, hex = "", at = ""]) => ({ rgb: parseHex(hex), at: Number(at) / 100 }));
    expect(metal).toHaveLength(6);
    const colourAt = (x: number): [number, number, number] => {
      const i = Math.max(
        1,
        metal.findIndex((s) => s.at >= x),
      );
      const [a, b] = [metal[i - 1], metal[i]];
      if (!a || !b) throw new Error("outside the gradient");
      const t = (x - a.at) / (b.at - a.at);
      const mix = (k: 0 | 1 | 2): number => a.rgb[k] * (1 - t) + b.rgb[k] * t;
      return [mix(0), mix(1), mix(2)];
    };
    // The box shows 1/size of the gradient, from place × (1 - 1/size) on. The moving light is the brightest ground.
    const lit = resolveColour({ mix: ["gold-bright", 35, "obsidian"] }, token);
    for (let k = 0; k <= 20; k++) {
      const x = place * (1 - 1 / size) + k / 20 / size;
      expect(contrast(colourAt(x), lit), x.toFixed(2)).toBeGreaterThanOrEqual(LARGE_OR_UI);
    }
  });
});

describe("[P0-08] token contrast (WCAG AA)", () => {
  it.each(contrastResults(token).map((r) => [colourLabel(r.fg), colourLabel(r.bg), r] as const))(
    "%s on %s meets its minimum",
    (_fg, _bg, result) => {
      expect(result.ratio).toBeGreaterThanOrEqual(result.min);
    },
  );

  it("the mixes in the pair list are the mixes tokens.css declares", () => {
    expect(css).toContain("--success-tint: color-mix(in srgb, var(--success) 6%, var(--surface));");
    expect(css).toContain(
      "--warning-tint: color-mix(in srgb, var(--warning) 14%, var(--surface));",
    );
  });

  it("every body-text pair is at least 4.5:1 and the list covers the text colours on each background", () => {
    const body = CONTRAST_PAIRS.filter((p) => p.min === BODY);
    expect(body.length).toBeGreaterThanOrEqual(14);
    for (const bg of ["pearl", "surface", "surface-2"]) {
      expect(body.some((p) => p.fg === "ink" && p.bg === bg)).toBe(true);
      expect(body.some((p) => p.fg === "ink-2" && p.bg === bg)).toBe(true);
    }
  });
});
