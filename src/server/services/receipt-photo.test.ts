import { describe, expect, it } from "vitest";
import { pickPhotoVariant } from "./receipt-photo";

const photo = (variants: { format: "avif" | "webp"; width: number; key: string }[]) => ({
  id: "u1",
  shopId: "s1",
  purpose: "receipt" as const,
  variants: variants.map((v) => ({ ...v, height: v.width })),
});
const P = "receipt-photos/s1/u1/";

describe("[P2-05] pickPhotoVariant: which stored file a receipt photo answers with", () => {
  it("the largest WebP, or AVIF when the browser takes it and one exists", () => {
    const p = photo([
      { format: "webp", width: 800, key: `${P}a-800.webp` },
      { format: "webp", width: 1600, key: `${P}a-1600.webp` },
      { format: "avif", width: 1600, key: `${P}a-1600.avif` },
    ]);
    expect(pickPhotoVariant(p, "image/webp,*/*")).toEqual({
      key: `${P}a-1600.webp`,
      type: "image/webp",
    });
    expect(pickPhotoVariant(p, "image/avif,image/webp")).toEqual({
      key: `${P}a-1600.avif`,
      type: "image/avif",
    });
    expect(pickPhotoVariant(p, null)?.type).toBe("image/webp");
  });

  it("never follows a stored key outside the upload's own prefix", () => {
    const p = photo([
      { format: "webp", width: 1600, key: "receipt-photos/s2/u9/a-1600.webp" },
      { format: "webp", width: 1600, key: "public/shops/s1/u1/a.webp" },
    ]);
    expect(pickPhotoVariant(p, "image/webp")).toBeNull();
    expect(pickPhotoVariant({ ...p, variants: null }, "image/webp")).toBeNull();
  });
});
