import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type SQL, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { displayVariant } from "@/lib/uploads";
import { closeDbPools } from "@/server/db/client";
import { publicImageUrl } from "@/server/images/cdn";
import { variantKeys } from "@/server/images/variant-keys";
import { movedPhotoStorage, storage } from "@/server/integrations/storage";
import type { ArchiveEntry } from "@/server/shop-move/archive";
import type { Row } from "@/server/shop-move/transform";
import { makeShop } from "../fixtures/factories";
import { openProduction, type Production } from "../support/shop-move";
import {
  addPhotos,
  cli,
  digestOf,
  exported,
  filesOf,
  force,
  importsInto,
  KEY,
  makePhoto,
  movable,
  photoFolder,
  resealed,
} from "../support/shop-move-fixtures";

/**
 * fu-B-p601tool step E (docs/plans/fu-B-p601tool.md §6, §7): the photos, and `clean-files`. One local bucket plays both
 * environments', so a test empties the shop's folder between the export and the import. Only folders of its own shops
 * are touched.
 */
let production: Production;
const folders = new Set<string>();
beforeAll(async () => {
  await closeDbPools();
  production = await openProduction();
}, 60_000);
afterAll(async () => {
  await production.close();
  for (const id of folders) await storage.deletePrefix(photoFolder(id));
});
const { run, moved, refused } = importsInto(() => production);
const one = async (q: SQL): Promise<Record<string, unknown>> =>
  [...(await production.owner.execute(q))][0] ?? {};

async function withPhotos(opts: { trading?: boolean } = {}) {
  const w = await movable(opts);
  folders.add(w.shop.id);
  const photos = await addPhotos(w.shop.id);
  return { ...w, photos, files: await filesOf(w.shop.id) };
}
const wipe = (shopId: string) => storage.deletePrefix(photoFolder(shopId));
const total = (photos: Awaited<ReturnType<typeof addPhotos>>): number =>
  Object.values(photos).reduce((n, p) => n + p.variants.length, 0);
const clean = (shopId: string, argv: string[] = [], appEnv = "test") =>
  production.use(() => cli(["clean-files", "--shops", shopId, ...argv], { appEnv }));

describe("[P6-01] photos: from one bucket to the other", () => {
  it("every photo in use arrives as it was, under production's address; a dry run and a second import write nothing", async () => {
    const w = await withPhotos();
    // Replaced long ago: not in use, so it stays behind.
    const old = await makePhoto(w.shop.id, "cover", "#101010");
    const n = total(w.photos);
    expect(w.files.size).toBe(n);
    const dryExport = await cli(["export", "--shops", w.shop.shopCode]);
    expect(dryExport.lines).toContain(`photo files ${String(n)} of 5 uploads`);
    const file = await exported([w.shop.shopCode]);
    await wipe(w.shop.id);

    const dry = await run(file);
    expect(dry.lines).toContain(`photo files ${String(n)}`);
    expect(await filesOf(w.shop.id)).toEqual(new Map());

    await moved(file);
    expect(await filesOf(w.shop.id)).toEqual(w.files);
    for (const { key, format } of Object.values(w.photos).flatMap((p) => p.variants)) {
      expect((await storage.get(key))?.contentType).toBe(`image/${format}`);
      expect(await movedPhotoStorage.isMoved(key)).toBe(true);
    }
    const url = (p: { variants: Parameters<typeof displayVariant>[0] }) =>
      publicImageUrl(displayVariant(p.variants)?.key ?? "");
    expect(
      await one(sql`SELECT s.logo_url, s.cover_url, s.logo_upload_id, s.cover_upload_id,
        (SELECT upload_id FROM shop_gallery g WHERE g.shop_id = s.id) AS gallery,
        (SELECT main_reward_upload_id FROM loyalty_programs p WHERE p.shop_id = s.id) AS reward,
        (SELECT banner_upload_id FROM offers o WHERE o.shop_id = s.id) AS banner,
        (SELECT count(*)::int FROM uploads u WHERE u.id = ${old.id}) AS old,
        (SELECT meta->>'photos' FROM audit_logs a WHERE a.action = 'shop.import' AND a.entity_id = s.id::text) AS photos
        FROM shops s WHERE s.id = ${w.shop.id}`),
    ).toEqual({
      logo_url: url(w.photos.logo),
      cover_url: url(w.photos.cover),
      logo_upload_id: w.photos.logo.id,
      cover_upload_id: w.photos.cover.id,
      gallery: w.photos.gallery.id,
      reward: w.photos.reward.id,
      banner: w.photos.banner.id,
      old: 0,
      photos: String(n),
    });

    const again = await run(file, ["--commit", "--expect", digestOf(dry)]);
    expect(again.lines.join()).toContain("all already imported");
    expect(await filesOf(w.shop.id)).toEqual(w.files);
  }, 90_000);

  it("the exporter stops, in a dry run too, on a file that is gone, changed or carries where it was taken", async () => {
    const w = await withPhotos();
    const [v] = w.photos.gallery.variants;
    if (!v) throw new Error("no file");
    const original = w.files.get(v.key) ?? Buffer.alloc(0);
    const type = `image/${v.format}`;
    const stopped = async (reason: RegExp) => {
      const list = path.join(tmpdir(), `shop-list-${newId()}`);
      for (const [argv, stdin] of [
        [["export", "--shops", w.shop.shopCode], Buffer.alloc(0)],
        [["export", "--shops", w.shop.shopCode, "--commit", "--list", list], KEY],
      ] as const) {
        const ran = await cli([...argv], { stdin });
        expect(ran.code).toBe(1);
        expect(ran.lines[0]).toMatch(new RegExp(`^${w.shop.shopCode} .*${reason.source}`));
      }
      await expect(rm(list)).rejects.toThrow("ENOENT");
    };
    await storage.delete(v.key);
    await stopped(/isn't in storage/);
    await storage.put(v.key, Buffer.concat([original, Buffer.from("x")]), type);
    await stopped(/isn't the plain picture/);
    // Its name and its hash agree, and still it doesn't move.
    const body = await sharp(original)
      .withExif({ IFD3: { GPSLatitude: "51/1 30/1 0/1" } })
      .webp()
      .toBuffer();
    const [size] = [await sharp(body).metadata()];
    const variants = [{ format: "webp" as const, width: size.width, height: size.height }];
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
    const prefix = `${photoFolder(w.shop.id)}${w.photos.gallery.id}/`;
    const keys = variantKeys(
      prefix,
      variants.map((x) => ({ ...x, hash })),
    );
    await storage.put(keys[0] ?? "", body, "image/webp");
    await force(sql`UPDATE uploads SET variants = ${JSON.stringify([{ ...variants[0], key: keys[0] }])}::text::jsonb
      WHERE id = ${w.photos.gallery.id}`);
    await stopped(/isn't the plain picture/);
  }, 90_000);
});

describe("[P6-01] photos: a refused import leaves no file", () => {
  let w: Awaited<ReturnType<typeof withPhotos>>;
  let file: Buffer;
  beforeAll(async () => {
    w = await withPhotos();
    file = await exported([w.shop.shopCode]);
    await wipe(w.shop.id);
  }, 60_000);

  /** Refused with and without `--commit`; the folder is as it was. */
  async function refusedBoth(forged: Buffer): Promise<string> {
    const before = await filesOf(w.shop.id);
    const said = await refused(forged);
    await refused(forged, ["--commit", "--expect", "0".repeat(64)]);
    expect(await filesOf(w.shop.id)).toEqual(before);
    return said;
  }
  const photosOf = async (change: (e: ArchiveEntry & { kind: "photo" }) => ArchiveEntry[]) =>
    resealed(file, { photos: change });

  it("a photo that is missing, extra, changed, of another type or not named by its row", async () => {
    const [v] = w.photos.logo.variants;
    const target = v?.key ?? "";
    const only = (fn: (e: ArchiveEntry & { kind: "photo" }) => ArchiveEntry[]) =>
      photosOf((e) => (e.key === target ? fn(e) : [e]));
    expect(await refusedBoth(await only(() => []))).toContain("a photo is missing");
    expect(
      await refusedBoth(
        await only((e) => [e, { ...e, key: `${photoFolder(w.shop.id)}${newId()}/a-1.webp` }]),
      ),
    ).toContain("no upload names");
    expect(
      await refusedBoth(await only((e) => [{ ...e, bytes: Buffer.from("<script>") }])),
    ).toContain("hash");
    expect(
      await refusedBoth(
        await only((e) => [{ ...e, bytes: Buffer.concat([e.bytes, Buffer.from("tail")]) }]),
      ),
    ).toContain("hash");
  }, 120_000);

  it("a row that names a private photo, a file elsewhere, or a reward picture that isn't its upload's", async () => {
    const uploads = (change: Row) =>
      resealed(file, { rows: { uploads: (r) => ({ ...r, ...change }) } });
    expect(await refusedBoth(await uploads({ purpose: "receipt" }))).toContain("uploads.purpose");
    expect(await refusedBoth(await uploads({ status: "submitted" }))).toContain("uploads.status");
    expect(
      await refusedBoth(
        await uploads({
          variants: `[{"format":"webp","width":9,"height":9,"key":"public/shops/${newId()}/${newId()}/a-9.webp"}]`,
        }),
      ),
    ).toContain("uploads.variants");
    expect(
      await refusedBoth(await uploads({ renderSpec: '{"template":"x","headline":"<b>"}' })),
    ).toContain("uploads.renderSpec");
    expect(
      await refusedBoth(
        await resealed(file, {
          rows: {
            loyaltyPrograms: (r) => ({
              ...r,
              mainReward: JSON.stringify({
                text: "Free tea",
                imageKey: `${photoFolder(w.shop.id)}${w.photos.reward.id}/other-1.webp`,
              }),
            }),
          },
        }),
      ),
    ).toContain("loyaltyPrograms.mainReward");
  }, 120_000);

  it("refused after the photos were written: they are taken away again; a leftover with the same bytes stays", async () => {
    const [v] = w.photos.cover.variants;
    if (!v) throw new Error("no file");
    await storage.put(v.key, w.files.get(v.key) ?? Buffer.alloc(0), `image/${v.format}`);
    const wrong = await refused(file, ["--commit", "--expect", "0".repeat(64)]);
    expect(wrong).toContain("--expect");
    expect([...(await filesOf(w.shop.id)).keys()]).toEqual([v.key]);
    await wipe(w.shop.id);
  }, 60_000);

  it("never writes over a different file: a dry run finds it, and it stays", async () => {
    const [v] = w.photos.cover.variants;
    const mine = Buffer.from("someone else's");
    await storage.put(v?.key ?? "", mine, "image/avif");
    expect(await refusedBoth(file)).toContain("a different file");
    expect([...(await filesOf(w.shop.id)).values()]).toEqual([mine]);
    await wipe(w.shop.id);
  }, 60_000);
});

describe("[P6-01] clean-files", () => {
  const left = async (shopId: string) => {
    const files = Array.from(
      { length: 3 },
      (_, i) => `${photoFolder(shopId)}${newId()}/a-${String(i + 1)}.webp`,
    );
    for (const key of files)
      expect(await movedPhotoStorage.putNew(key, Buffer.from("x"), "image/webp")).toBe(true);
    return files;
  };

  it("removes what a killed import wrote, and nothing else; a dry run only counts", async () => {
    const [shopId, neighbour] = [newId(), newId()];
    folders.add(shopId).add(neighbour);
    await left(shopId);
    const others = await left(neighbour);
    const foreign = `${photoFolder(shopId)}${newId()}/kept-1.webp`;
    await storage.put(foreign, Buffer.from("not the import's"), "image/webp");
    const dry = await clean(shopId);
    expect(dry.lines.join("\n")).toContain("dry run, would remove 3 files");
    expect((await filesOf(shopId)).size).toBe(4);

    const real = await clean(shopId, ["--commit"]);
    expect(real.lines.join("\n")).toContain("removed 3 files");
    // Something the import didn't write is for a person to look at.
    expect(real.lines.join("\n")).toContain("left alone 1");
    expect(real.code).toBe(1);
    expect([...(await filesOf(shopId)).keys()]).toEqual([foreign]);
    expect([...(await filesOf(neighbour)).keys()].sort()).toEqual(others.sort());
    expect((await clean(neighbour, ["--commit"])).code).toBe(0);
    expect((await filesOf(neighbour)).size).toBe(0);
  }, 60_000);

  it("a shop that is on production keeps every file, also when it is named beside one that isn't", async () => {
    const shop = await production.use(() => makeShop());
    const gone = newId();
    folders.add(shop.id).add(gone);
    await left(shop.id);
    await left(gone);
    const ran = await clean(`${gone},${shop.id}`, ["--commit"]);
    expect(ran.code).toBe(1);
    expect(ran.lines.join("\n")).toContain(`${shop.shopCode} is on production`);
    expect((await filesOf(shop.id)).size).toBe(3);
    expect((await filesOf(gone)).size).toBe(3);
  }, 60_000);

  it("a file that an upload of another shop names is in use", async () => {
    const gone = newId();
    folders.add(gone);
    const [key = ""] = await left(gone);
    await production.use(async () => {
      const other = await makeShop();
      await force(sql`INSERT INTO uploads (id, shop_id, purpose, content_type, size, status, expires_at, etag,
          submitted_at, processed_at, variants)
        VALUES (${newId()}, ${other.id}, 'logo', 'image/png', 1, 'ready', now(), 'e', now(), now(),
          jsonb_build_array(jsonb_build_object('key', ${key}::text)))`);
    });
    const ran = await clean(gone, ["--commit"]);
    expect(ran.code).toBe(1);
    expect((await filesOf(gone)).size).toBe(3);
  }, 60_000);

  it("waits for no import: it is refused while one runs, and on staging", async () => {
    const gone = newId();
    folders.add(gone);
    await left(gone);
    await production.owner.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('shop_move:import', 0))`);
      const ran = await clean(gone, ["--commit"]);
      expect(ran.code).toBe(1);
      expect(ran.lines.join()).toContain("an import is running");
    });
    expect((await clean(gone, ["--commit"], "staging")).code).toBe(2);
    expect((await filesOf(gone)).size).toBe(3);
  }, 60_000);
});
