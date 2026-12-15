import { describe, expect, it } from "vitest";
import { photoSrcSets } from "@/lib/uploads";
import { variantKeys } from "./variant-keys";

const PREFIX = "public/shops/s1/u1/";
const grid = (widths: number[], formats: ("avif" | "webp")[] = ["avif", "webp"]) =>
  widths.flatMap((width) =>
    formats.map((format) => ({ format, width, hash: `${format}${String(width)}`.padEnd(16, "0") })),
  );

describe("[P5-08] variant keys: a complete set's files name their siblings", () => {
  it("names every file of a complete set `<set>-<formats>_<widths>-<width>.<format>` under the prefix", () => {
    const keys = variantKeys(PREFIX, grid([640, 1280, 1920]));
    expect(keys).toHaveLength(6);
    const set =
      /^public\/shops\/s1\/u1\/([0-9a-f]{16})-aw_640_1280_1920-(640|1280|1920)\.(avif|webp)$/;
    for (const k of keys) expect(k).toMatch(set);
    expect(new Set(keys.map((k) => set.exec(k)?.[1])).size).toBe(1);
    expect(keys[0]).toMatch(/-640\.avif$/);
    expect(keys[5]).toMatch(/-1920\.webp$/);
  });

  it("the set hash changes when any one file's content does (immutable CDN keys)", () => {
    const a = variantKeys(PREFIX, grid([128, 256]));
    const changed = grid([128, 256]).map((v, i) => (i === 3 ? { ...v, hash: "f".repeat(16) } : v));
    const b = variantKeys(PREFIX, changed);
    expect(a.every((k, i) => k !== b[i])).toBe(true);
    // The order the files come in doesn't change the names.
    expect(variantKeys(PREFIX, [...grid([128, 256])].reverse())).toEqual([...a].reverse());
  });

  it("a set's largest WebP URL lists exactly the files written, per format", () => {
    const keys = variantKeys(PREFIX, grid([640, 1280, 1920]));
    const base = "https://cdn.example/";
    const sets = photoSrcSets(`${base}${keys[5] ?? ""}`);
    const listed = (s: string | null | undefined) =>
      (s ?? "").split(", ").map((e) => e.split(" ")[0]?.slice(base.length));
    expect(listed(sets?.avif)).toEqual(keys.filter((k) => k.endsWith(".avif")));
    expect(listed(sets?.webp)).toEqual(keys.filter((k) => k.endsWith(".webp")));
  });

  it("WebP-only sets (receipts) say `w`; a collapsed small source is a one-width set", () => {
    expect(variantKeys(PREFIX, grid([1600], ["webp"]))[0]).toMatch(/-w_1600-1600\.webp$/);
    expect(variantKeys(PREFIX, grid([300]))[1]).toMatch(/-aw_300-300\.webp$/);
  });

  it("an incomplete or odd set keeps the older name (no sibling it doesn't have is ever claimed)", () => {
    const missing = grid([640, 1280]).slice(0, 3);
    expect(variantKeys(PREFIX, missing)).toEqual(
      missing.map((v) => `${PREFIX}${v.hash}-${String(v.width)}.${v.format}`),
    );
    const dup = [...grid([640]), ...grid([640])];
    expect(variantKeys(PREFIX, dup)[0]).toBe(`${PREFIX}${dup[0]?.hash ?? ""}-640.avif`);
    const five = grid([10, 20, 30, 40, 50], ["webp"]);
    expect(variantKeys(PREFIX, five)[4]).toBe(`${PREFIX}${five[4]?.hash ?? ""}-50.webp`);
    expect(variantKeys(PREFIX, [])).toEqual([]);
  });
});
