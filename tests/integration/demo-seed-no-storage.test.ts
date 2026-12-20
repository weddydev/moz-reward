import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { offers, uploads } from "@/server/db/schema";

// Staging before H-08b: no object storage at all. env() is cached per module graph (tests/setup.integration.ts
// reads it first), so the storage env goes and the modules are loaded afresh, like tests/integration/storage.test.ts.
const STORAGE_ENV = [
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_PRIVATE_BUCKET",
  "S3_PRIVATE_ACCESS_KEY_ID",
  "S3_PRIVATE_SECRET_ACCESS_KEY",
  "S3_PUBLIC_BASE_URL",
] as const;

const load = async () => {
  const [client, engagement, demo, envMod, store, keys, rate] = await Promise.all([
    import("@/server/db/client"),
    import("@/server/db/demo-engagement"),
    import("@/server/db/demo-seed"),
    import("@/server/env"),
    import("@/server/integrations/storage"),
    import("@/server/security/keys"),
    import("@/server/security/rate-limit"),
  ]);
  return { client, engagement, demo, envMod, store, keys, rate };
};
let m: Awaited<ReturnType<typeof load>>;

beforeAll(async () => {
  for (const name of STORAGE_ENV) vi.stubEnv(name, "");
  vi.resetModules();
  m = await load();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const db = () => m.client.testOwnerDb();
const seed = () =>
  m.demo.runDemoSeed(m.client.dbAs("system"), {
    key: m.keys.purposeKey("demo-seed"),
    emailBase: "demo@mozrewards.test",
    authSecret: m.envMod.env().AUTH_SECRET,
    // DR-04: the committed listing photos (30 through the image pipeline) aren't this file's subject; demo-seed.test.ts.
    listingPhotos: false,
  });
const brewId = () => m.demo.DEMO_SHOPS[0].id;
const brewOffers = () =>
  db().select().from(offers).where(eq(offers.shopId, brewId())).orderBy(offers.title);

describe("[P3-14] demo seed on an environment without object storage (staging before H-08b, KI-235)", () => {
  it("seeds the offers that need no banner, leaves the bannered ones with one warning, and a re-run adds nothing", async () => {
    await m.rate.limiterRedis().del(m.rate.limiterKey(`offer-publish:shop:${brewId()}`));
    expect(m.store.storageConfigured("public")).toBe(false);
    const titles = m.engagement.DEMO_OFFER_TITLES;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const storageLines = () =>
      warn.mock.calls.filter((c) => String(c[0]).includes("storage is not configured"));

    // A published offer needs its banner (offers_published_complete): only the private offer can go in.
    const first = await seed();
    expect(first).toMatchObject({ offers: 1, offersSkipped: titles.length - 1 });
    const rows = await brewOffers();
    expect(rows.map((o) => o.audience)).toEqual(["private"]);
    expect(rows[0]?.bannerUploadId).toBeNull();
    expect(await db().select().from(uploads).where(eq(uploads.shopId, brewId()))).toEqual([]);
    expect(storageLines()).toHaveLength(1);
    expect(String(storageLines()[0]?.[0])).toContain(
      `${String(titles.length - 1)} Brew & Bloom offer(s) with a banner not seeded`,
    );

    const again = await seed();
    expect(again).toMatchObject({ offers: 0, offersSkipped: titles.length - 1 });
    expect((await brewOffers()).map((o) => o.id)).toEqual(rows.map((o) => o.id));
    expect(storageLines()).toHaveLength(2);
  });

  it("[P4-10] D2: the demo listings' photos are skipped with one line (no object storage); the Market is still seeded", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "demo-photos-none-"));
    await writeFile(path.join(dir, "road-bike-1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await writeFile(
      path.join(dir, "sources.json"),
      JSON.stringify([
        {
          file: "road-bike-1.jpg",
          listing: "Road bike, 54 cm aluminium frame",
          page: "https://www.pexels.com/photo/road-bike-1/",
          photographer: "Test Photographer",
          licence: "Pexels License",
          fetched: "2026-12-13",
        },
      ]),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const run = await m.demo.runDemoSeed(m.client.dbAs("system"), {
        key: m.keys.purposeKey("demo-seed"),
        emailBase: "demo@mozrewards.test",
        authSecret: m.envMod.env().AUTH_SECRET,
        board: false,
        listingPhotos: { dir },
      });
      expect(run.market).toMatchObject({ photos: 0, photosSkipped: 0 });
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(
        lines.filter((l) =>
          l.includes("demo listing photos not seeded: this environment has no object storage"),
        ),
      ).toHaveLength(1);
      expect(
        await db().select({ id: uploads.id }).from(uploads).where(eq(uploads.purpose, "listing")),
      ).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("a real upload still refuses: the storage module's own check is unchanged", async () => {
    await expect(
      m.store.storage.put("public/x/y.txt", Buffer.from("x"), "text/plain"),
    ).rejects.toThrow(/Storage is not configured/);
  });

  it("the first run once storage is set up adds the bannered offers, with their banners, and nothing twice", async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    m = await load();
    expect(m.store.storageConfigured("public")).toBe(true);
    const privateBefore = (await brewOffers()).map((o) => o.id);
    const result = await seed();
    expect(result).toMatchObject({
      offers: m.engagement.DEMO_OFFER_TITLES.length - 1,
      offersSkipped: 0,
    });
    const rows = await brewOffers();
    expect(rows).toHaveLength(m.engagement.DEMO_OFFER_TITLES.length);
    expect(rows.filter((o) => o.audience === "private").map((o) => o.id)).toEqual(privateBefore);
    for (const o of rows) if (o.audience !== "private") expect(o.bannerUploadId).not.toBeNull();
  });
});
