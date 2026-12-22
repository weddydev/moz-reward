import { createHash } from "node:crypto";
import sharp, { type Sharp } from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { UploadVariant } from "@/lib/uploads";
import { MAX_INPUT_PIXELS, MAX_SIDE, processImage } from "@/server/images/process";
import { variantKeys } from "@/server/images/variant-keys";
import {
  checkPhotoFiles,
  type MovedPhoto,
  movedPhoto,
  onlyPhotoLoaders,
  PHOTO_LIMITS,
} from "./photos";
import type { Row } from "./transform";

/** fu-B-p601tool step E (plan §7, review point 15): a photo moves only as the plain picture its row names. */
const SHOP = "01900000-0000-7000-8000-000000000001";
const ID = "01900000-0000-7000-8000-000000000002";
const PREFIX = `public/shops/${SHOP}/${ID}/`;
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);

type File = { format: "avif" | "webp"; width: number; height: number; body: Buffer };
/** The row and files of these pictures, named as the upload pipeline names them. */
function photoOf(files: readonly File[], older = false): [MovedPhoto, Map<string, Buffer>] {
  const hashed = files.map((f) => ({ ...f, hash: hash(f.body) }));
  const keys = older
    ? hashed.map((f) => `${PREFIX}${f.hash}-${String(f.width)}.${f.format}`)
    : variantKeys(PREFIX, hashed);
  const variants = files.map(({ format, width, height }, i): UploadVariant => ({
    format,
    width,
    height,
    key: keys[i] ?? "",
  }));
  return [
    { id: ID, shopId: SHOP, variants },
    new Map(files.map((f, i) => [keys[i] ?? "", f.body])),
  ];
}
const verdict = (files: readonly File[], older = false) =>
  checkPhotoFiles(...photoOf(files, older));

let source: Buffer;
let real: File[];
beforeAll(async () => {
  source = await sharp({
    create: { width: 700, height: 400, channels: 3, background: "#c96a2b" },
  })
    .png()
    .toBuffer();
  real = (await processImage(source, "image/png", "gallery")).variants;
}, 30_000);
const first = (format: "avif" | "webp"): File => {
  const found = real.find((f) => f.format === format);
  if (!found) throw new Error("no such file");
  return found;
};
/** One picture of the same size with something done to it. */
const doctored = async (format: "avif" | "webp", change: (s: Sharp) => Sharp): Promise<File> => {
  const { width, height } = first(format);
  const s = change(sharp(source).resize({ width, height }));
  return { format, width, height, body: await s[format]().toBuffer() };
};

describe("[P6-01] shop-move photos", () => {
  it("the limits are the upload pipeline's own", () => {
    expect(PHOTO_LIMITS).toEqual({ side: MAX_SIDE, pixels: MAX_INPUT_PIXELS });
  });

  it("takes what the pipeline wrote, under its names of today and the older ones", async () => {
    expect(real).toHaveLength(4);
    expect(await verdict(real)).toBeNull();
    expect(await verdict(real, true)).toBeNull();
    expect(await verdict([first("webp")])).toBeNull();
  });

  it("refuses a file that is missing, extra, empty, changed or swapped", async () => {
    const [photo, files] = photoOf(real);
    const [key = "", other = ""] = files.keys();
    const without = new Map(files);
    without.delete(key);
    expect(await checkPhotoFiles(photo, without)).toMatch(/missing/);
    expect(await checkPhotoFiles(photo, new Map([...files, [`${PREFIX}x.webp`, source]]))).toMatch(
      /missing/,
    );
    const put = (body: Buffer) => checkPhotoFiles(photo, new Map([...files, [key, body]]));
    expect(await put(Buffer.alloc(0))).toMatch(/hash/);
    expect(await put(files.get(other) ?? source)).toMatch(/hash/);
    const bit = Buffer.from(files.get(key) ?? source);
    bit[bit.length - 9] = (bit[bit.length - 9] ?? 0) ^ 1;
    expect(await put(bit)).toMatch(/hash/);
  });

  it("refuses another type than its name says, whatever the hash", async () => {
    const webp = first("webp");
    const avif = first("avif");
    expect(await verdict([{ ...webp, body: avif.body }])).toMatch(/plain/);
    expect(await verdict([{ ...avif, body: webp.body }])).toMatch(/plain/);
    expect(await verdict([{ ...webp, body: source }])).toMatch(/plain/);
    expect(await verdict([{ ...webp, body: Buffer.from("<svg/>") }])).toMatch(/plain/);
  });

  it.each(["avif", "webp"] as const)(
    "%s: refuses EXIF, XMP, a colour profile, bytes after the end and a file cut short",
    async (format) => {
      const plain = await doctored(format, (s) => s);
      expect(await verdict([plain])).toBeNull();
      const gps = { IFD0: { Copyright: "Zoe" }, IFD3: { GPSLatitude: "51/1 30/1 0/1" } };
      for (const change of [
        (s: Sharp) => s.withExif(gps),
        (s: Sharp) => s.withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'),
        (s: Sharp) => s.withIccProfile("p3"),
      ])
        expect(await verdict([await doctored(format, change)])).toMatch(/plain|more than/);
      const tail = Buffer.concat([plain.body, Buffer.from("GPS 51.5,-0.1")]);
      expect(await verdict([{ ...plain, body: tail }])).toMatch(/plain/);
      const cut = plain.body.subarray(0, plain.body.length - 24);
      expect(await verdict([{ ...plain, body: cut }])).toMatch(/plain/);
    },
  );

  it("decodes every pixel: a sound frame around broken picture data is refused", async () => {
    const plain = first("webp");
    const body = Buffer.from(plain.body);
    // The chunk list stays right; the VP8 data inside it doesn't.
    body.fill(0xff, 40, body.length - 2);
    expect(await verdict([{ ...plain, body }])).toMatch(/decode/);
  });

  it("refuses an animation, and a size other than its row's", async () => {
    const frame = { create: { width: 64, height: 64, channels: 3 as const, background: "#fff" } };
    const frames = await Promise.all(
      ["#f00", "#00f"].map((background) =>
        sharp({ create: { ...frame.create, background } })
          .png()
          .toBuffer(),
      ),
    );
    const moving = await sharp(frames, { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect(await verdict([{ format: "webp", width: 64, height: 64, body: moving }])).toMatch(
      /plain/,
    );
    expect(await verdict([{ ...first("webp"), height: 5 }])).toMatch(/size/);
    expect(await verdict([{ ...first("webp"), width: 5 }])).toMatch(/size/);
  });

  it("the CLI's process keeps the two loaders it needs, and no other", async () => {
    onlyPhotoLoaders();
    try {
      expect(await verdict(real)).toBeNull();
      await expect(sharp(source).metadata()).rejects.toThrow("unsupported");
    } finally {
      sharp.unblock({ operation: ["VipsForeignLoad"] });
    }
  });

  it("a row counts only as a ready public photo with its files under its own folder", () => {
    const [photo] = photoOf(real);
    const row: Row = {
      id: ID,
      shopId: SHOP,
      purpose: "gallery",
      status: "ready",
      variants: JSON.stringify(photo.variants),
    };
    expect(movedPhoto(row)).toEqual(photo);
    const variants = (change: Partial<UploadVariant> & Record<string, unknown>) => ({
      variants: JSON.stringify([{ ...photo.variants[0], ...change }]),
    });
    for (const [column, change] of [
      ["purpose", { purpose: "receipt" }],
      ["purpose", { purpose: "listing" }],
      ["status", { status: "submitted" }],
      ["variants", { variants: null }],
      ["variants", { variants: "[]" }],
      ["variants", { variants: "not json" }],
      ["variants", { variants: JSON.stringify([...photo.variants, ...photo.variants]) }],
      ["variants", variants({ key: `public/shops/${ID}/${ID}/a-1.webp` })],
      ["variants", variants({ key: `${PREFIX}../x/a-1.webp` })],
      ["variants", variants({ key: `${PREFIX}a.html` })],
      ["variants", variants({ width: 0 })],
      ["variants", variants({ width: MAX_SIDE + 1 })],
      ["variants", variants({ note: "hello" })],
    ] as const)
      expect(movedPhoto({ ...row, ...change }), JSON.stringify(change)).toBe(column);
  });
});
