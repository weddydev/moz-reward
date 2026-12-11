import { randomInt } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { listingPublicPrefixOf, publishedListingKey, type UploadVariant } from "@/lib/uploads";
import {
  type AdminScope,
  type CustomerScope,
  mintAdminScope,
  mintCustomerScope,
  systemScope,
} from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  listingPhotos,
  listingReveals,
  listings,
  marketplaceSellers,
  uploads,
  userBlocks,
} from "@/server/db/schema";
import { privateStorage, storage } from "@/server/integrations/storage";
import { dsarFileKey, runDsarExportJob } from "@/server/jobs/dsar-export-job";
import { removeErasedFiles, runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { listingPhotoPath, type OpenPhone, readDsarData, readDsarFiles } from "@/server/repos/dsar";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { openCustomerDataRequest, requestOwnDataExport } from "@/server/services/data-requests";
import { runRetention } from "@/server/services/retention-job";
import { makeAdmin, makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { ensureBucket } from "../support/storage";

/**
 * [P4-01] step F (plan docs/phases/P4-01-plan.md §5, §9 MUST 1/2/8; COMPLIANCE §2.6 "Marketplace listings: 30 days
 * after end", "Reveal logs: 12 months", §2.7 "marketplace listings removed", DSAR scope "listings, reveal logs"):
 * the retention purge (day 29 kept, day 31 gone with its photo objects and sealed number; the worker's database
 * guard), the erasure cascade (listings, photos and their files, blocks both ways, the seller record, open uploads),
 * and the customer's export carrying their listing photos as files. Listings are seeded by the owner role (no guard),
 * so statuses and times are exact; photo files are written straight to MinIO at the keys the pipeline uses.
 */

const SCOPE = systemScope("test: listing lifecycle");
const DAY = 86_400_000;
const DENIED = "42501";
const IP = "203.0.113.41";
const ago = (ms: number) => new Date(Date.now() - ms);

beforeAll(async () => {
  await ensureBucket();
});

/** Letters only, unique per call: something the PII scan can look for. */
const tag = (): string =>
  Array.from({ length: 12 }, () => "abcdefghjkmnpqrstuvwxyz".charAt(randomInt(23))).join("");

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function seller(): Promise<{ id: string; scope: CustomerScope }> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, {
    fullName: "Ayesha Khan",
    isAdultConfirmed: true,
    adultConfirmedAt: new Date(),
  });
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

type Seed = {
  status?: "active" | "pending_review" | "sold" | "ended" | "removed";
  endedAt?: Date | null;
  expiresAt?: Date;
  createdAt?: Date;
  title?: string;
  description?: string;
  business?: { name: string; address: string };
  phone?: string;
};

/** A listing written by the owner role (exact status and times); its number sealed as the service seals it. */
async function listing(sellerId: string, o: Seed = {}): Promise<string> {
  const id = newId();
  const status = o.status ?? "active";
  const open = status === "active" || status === "pending_review";
  const sealed = o.phone ? sealField(fieldKeyring(), o.phone, listingPhoneContext(id)) : null;
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status,
      title: o.title ?? "Oak table",
      description: o.description ?? "Solid oak, seats four.",
      pricePence: 4500,
      category: "home_furniture",
      areaLabel: "Leeds",
      sellerType: o.business ? "business" : "private",
      businessName: o.business?.name ?? null,
      businessAddress: o.business?.address ?? null,
      contactPhoneEnc: sealed?.ciphertext ?? null,
      contactPhoneKeyId: sealed?.keyId ?? null,
      createdAt: o.createdAt ?? new Date(),
      expiresAt: o.expiresAt ?? new Date(Date.now() + 30 * DAY),
      endedAt: open ? null : (o.endedAt ?? new Date()),
    });
  return id;
}

const PIXEL = Buffer.from("not-really-an-image");

/**
 * A ready listing photo named by `listingId` at `position`, with its private variants and (when `published`) its
 * public copy written to MinIO at the pipeline's keys.
 */
async function photo(
  sellerId: string,
  listingId: string | null,
  o: { position?: number; published?: boolean; released?: boolean } = {},
): Promise<{ id: string; variants: UploadVariant[] }> {
  const id = newId();
  const variants: UploadVariant[] = [
    { format: "webp", width: 640, height: 480, key: `listing-photos/${id}/a1-640.webp` },
    { format: "webp", width: 1280, height: 960, key: `listing-photos/${id}/a1-1280.webp` },
    { format: "avif", width: 640, height: 480, key: `listing-photos/${id}/a1-640.avif` },
  ];
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: null,
      ownerUserId: sellerId,
      requestedBy: sellerId,
      purpose: "listing",
      contentType: "image/jpeg",
      size: 1000,
      status: "ready",
      expiresAt: new Date(Date.now() + 5 * 60_000),
      submittedAt: new Date(),
      processedAt: new Date(),
      attachedAt: listingId ? new Date() : null,
      releasedAt: o.released ? new Date() : null,
      etag: "etag",
      variants,
    });
  for (const v of variants) {
    await privateStorage.put(
      v.key,
      Buffer.concat([PIXEL, Buffer.from(v.key)]),
      `image/${v.format}`,
    );
    if (o.published) await storage.put(publishedListingKey(id, v.key), PIXEL, `image/${v.format}`);
  }
  if (listingId) {
    // The photo guard takes a photo on an open listing only: a closed one is reopened for the insert, then closed
    // again as it was (the owner role; listings_guard checks moz_app only).
    const [l] = await db()
      .select({ status: listings.status, endedAt: listings.endedAt })
      .from(listings)
      .where(eq(listings.id, listingId));
    const closed = l && l.status !== "active" && l.status !== "pending_review";
    if (closed)
      await db()
        .update(listings)
        .set({ status: "active", endedAt: null })
        .where(eq(listings.id, listingId));
    await db()
      .insert(listingPhotos)
      .values({ listingId, uploadId: id, position: o.position ?? 0 });
    if (closed)
      await db()
        .update(listings)
        .set({ status: l.status, endedAt: l.endedAt })
        .where(eq(listings.id, listingId));
  }
  return { id, variants };
}

const uploadRow = async (id: string) => {
  const [r] = await db().select().from(uploads).where(eq(uploads.id, id));
  if (!r) throw new Error(`no upload ${id}`);
  return r;
};

const listingExists = async (id: string) =>
  (await db().select({ id: listings.id }).from(listings).where(eq(listings.id, id))).length === 1;

/** Every private variant and the public copy of a photo are gone. */
async function filesGone(p: { id: string; variants: UploadVariant[] }): Promise<boolean> {
  for (const v of p.variants) if (await privateStorage.get(v.key)) return false;
  return (await storage.list(listingPublicPrefixOf({ id: p.id }))).length === 0;
}

async function filesThere(p: { id: string; variants: UploadVariant[] }): Promise<boolean> {
  for (const v of p.variants) if (!(await privateStorage.get(v.key))) return false;
  return true;
}

describe("[P4-01] retention: a listing goes 30 days after it ends, with its photos and number", () => {
  it("day 29 kept, day 31 gone: the row, its sealed number, its photo rows and objects (its reveals stay, C-215)", async () => {
    const s = await seller();
    const viewer = await makeUser();
    const due: { listing: string; photo: { id: string; variants: UploadVariant[] } }[] = [];
    const kept: { listing: string; photo: { id: string; variants: UploadVariant[] } }[] = [];
    // Ended 31 days ago in each way a listing ends: sold, ended (the seller's delete), removed, and an active one
    // that expired 31 days ago without ending.
    for (const o of [
      { status: "sold", endedAt: ago(31 * DAY) },
      { status: "ended", endedAt: ago(31 * DAY) },
      { status: "removed", endedAt: ago(31 * DAY) },
      { status: "active", expiresAt: ago(31 * DAY), createdAt: ago(61 * DAY) },
    ] as const) {
      const id = await listing(s.id, { ...o, phone: "+447700900456" });
      due.push({ listing: id, photo: await photo(s.id, id, { published: true }) });
    }
    // Day 29: the same, a day short of the period; and a live listing.
    for (const o of [
      { status: "sold", endedAt: ago(29 * DAY) },
      { status: "ended", endedAt: ago(29 * DAY) },
      { status: "active", expiresAt: ago(29 * DAY), createdAt: ago(59 * DAY) },
      { status: "active" },
    ] as const) {
      const id = await listing(s.id, { ...o, phone: "+447700900456" });
      kept.push({ listing: id, photo: await photo(s.id, id, { published: true }) });
    }
    // P4-03 (C-215): a recent reveal of a listing past its period stays for its own 12 months (no cascade).
    const keptReveal = newId();
    await db().insert(listingReveals).values({
      id: keptReveal,
      listingId: due[0]!.listing,
      viewerId: viewer.id,
      sellerId: s.id,
      revealDay: "2026-12-01",
    });
    const sealedBefore = await db()
      .select({ enc: sql<string>`contact_phone_enc` })
      .from(listings)
      .where(
        inArray(
          listings.id,
          due.map((d) => d.listing),
        ),
      );
    expect(sealedBefore).toHaveLength(4);

    const result = await runRetention(SCOPE);
    expect(result.budgetHit).toBe(0);
    expect(result.listings).toBeGreaterThanOrEqual(4);
    expect(result.listingPhotos).toBeGreaterThanOrEqual(4);
    expect(result.listingPhotoFiles).toBeGreaterThanOrEqual(4);

    for (const d of due) {
      expect(await listingExists(d.listing), `listing ${d.listing} purged`).toBe(false);
      expect(
        await db().select().from(listingPhotos).where(eq(listingPhotos.listingId, d.listing)),
      ).toEqual([]);
      expect(await uploadRow(d.photo.id)).toMatchObject({ status: "discarded" });
      expect(await filesGone(d.photo), `photo ${d.photo.id} files gone`).toBe(true);
    }
    expect(
      (
        await db()
          .select({ id: listingReveals.id })
          .from(listingReveals)
          .where(eq(listingReveals.listingId, due[0]!.listing))
      ).map((r) => r.id),
    ).toEqual([keptReveal]);
    // The sealed numbers are nowhere any more.
    for (const { enc } of sealedBefore) {
      const left = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM listings WHERE contact_phone_enc = ${enc}`,
      );
      expect([...left][0]?.n).toBe(0);
    }
    for (const k of kept) {
      expect(await listingExists(k.listing), `listing ${k.listing} kept`).toBe(true);
      expect(await uploadRow(k.photo.id)).toMatchObject({ status: "ready", releasedAt: null });
      expect(await filesThere(k.photo), `photo ${k.photo.id} files kept`).toBe(true);
    }

    // A second run finds nothing more of these.
    const again = await runRetention(SCOPE);
    expect(again.listings).toBe(0);
    expect(again.listingPhotos).toBe(0);
  }, 120_000);

  it("the worker can't delete a listing before its 30 days, nor a reveal log before 12 months (day 364 kept, 366 gone, after the listing's purge)", async () => {
    const s = await seller();
    const viewer = await makeUser();
    const young = await listing(s.id, { status: "sold", endedAt: ago(29 * DAY) });
    const live = await listing(s.id);
    for (const id of [young, live])
      expect(
        await pgCode(() =>
          dbAs("system").execute(sql`DELETE FROM listings WHERE id = ${id}::uuid`),
        ),
      ).toBe(DENIED);

    // [P4-03] C-215: the reveals of a listing this run purges (ended 31 days ago) follow their own 12 months.
    const other = await listing(s.id, { status: "ended", endedAt: ago(31 * DAY) });
    const reveal = async (at: Date) => {
      const id = newId();
      await db()
        .insert(listingReveals)
        .values({
          id,
          listingId: other,
          viewerId: viewer.id,
          sellerId: s.id,
          revealDay: at.toISOString().slice(0, 10),
          createdAt: at,
        });
      return id;
    };
    const old = await reveal(new Date(Date.now() - 366 * DAY));
    const recent = await reveal(new Date(Date.now() - 364 * DAY));
    expect(
      await pgCode(() =>
        dbAs("system").execute(sql`DELETE FROM listing_reveals WHERE id = ${recent}::uuid`),
      ),
    ).toBe(DENIED);

    const result = await runRetention(SCOPE);
    expect(result.listingReveals).toBeGreaterThanOrEqual(1);
    const left = await db()
      .select({ id: listingReveals.id })
      .from(listingReveals)
      .where(inArray(listingReveals.id, [old, recent]));
    expect(left.map((r) => r.id)).toEqual([recent]);
    expect(await listingExists(other)).toBe(false);
    expect(await listingExists(young)).toBe(true);
    expect(await listingExists(live)).toBe(true);
  }, 60_000);
});

/** Every text-like column of every base table (spatial_ref_sys aside). */
async function piiHits(needles: readonly string[]): Promise<string[]> {
  const cols = await db().execute<{ table: string; column: string }>(sql`
    SELECT c.table_name AS table, c.column_name AS column
      FROM information_schema.columns c
      JOIN pg_class k ON k.relname = c.table_name AND k.relkind = 'r'
      JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = 'public'
     WHERE c.table_schema = 'public' AND c.table_name <> 'spatial_ref_sys'
       AND c.udt_name IN ('text', 'varchar', 'bpchar', 'json', 'jsonb', '_text', 'citext')`);
  const hits: string[] = [];
  for (const { table, column } of cols) {
    for (const needle of needles) {
      const rows = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}
             WHERE ${sql.identifier(column)}::text ILIKE ${`%${needle}%`}`,
      );
      if (([...rows][0]?.n ?? 0) > 0) hits.push(`${table}.${column} ∋ ${needle}`);
    }
  }
  return hits;
}

describe("[P4-01] erasure removes the customer's marketplace data at once (COMPLIANCE §2.7)", () => {
  it("deletes their listings, photos and files, blocks both ways and seller record; ends open uploads; others untouched; reveals stay their 12 months", async () => {
    const s = await seller();
    const t = { title: tag(), description: tag(), business: tag(), address: tag() };
    const active = await listing(s.id, {
      title: `Bike ${t.title}`,
      description: `Ride ${t.description}`,
      business: { name: `Shop ${t.business}`, address: `1 ${t.address} Street` },
      phone: "+447700900789",
    });
    const ended = await listing(s.id, { status: "sold", endedAt: ago(2 * DAY) });
    const live = await photo(s.id, active, { published: true });
    const second = await photo(s.id, active, { position: 1, published: true });
    const old = await photo(s.id, ended);
    const released = await photo(s.id, null, { released: true });
    const loose = await photo(s.id, null); // processed, never attached
    const issued = newId();
    await db()
      .insert(uploads)
      .values({
        id: issued,
        shopId: null,
        ownerUserId: s.id,
        requestedBy: s.id,
        purpose: "listing",
        contentType: "image/jpeg",
        size: 1000,
        status: "issued",
        expiresAt: new Date(Date.now() + 9 * 60_000),
      });
    await db().insert(marketplaceSellers).values({ userId: s.id, sellerCode: "abcdefghjk12" });
    // Someone else: their listing, a reveal of it by the erased customer, and blocks each way.
    const other = await seller();
    const theirs = await listing(other.id);
    const theirPhoto = await photo(other.id, theirs, { published: true });
    await db().insert(marketplaceSellers).values({ userId: other.id, sellerCode: "abcdefghjk34" });
    await db().insert(userBlocks).values({ blockerId: s.id, blockedId: other.id });
    await db().insert(userBlocks).values({ blockerId: other.id, blockedId: s.id });
    const third = await seller();
    await db().insert(userBlocks).values({ blockerId: other.id, blockedId: third.id });
    const revealId = newId();
    await db().insert(listingReveals).values({
      id: revealId,
      listingId: theirs,
      viewerId: s.id,
      sellerId: other.id,
      revealDay: "2026-12-01",
    });
    // P4-03 (C-215): someone else's reveals of the erased customer's listing stay, pseudonymous, for their own 12
    // months: one from 364 days ago is kept, one from 366 days ago goes with the next retention run.
    const ofTheirsRecent = newId();
    const ofTheirsOld = newId();
    for (const [id, days] of [
      [ofTheirsRecent, 364],
      [ofTheirsOld, 366],
    ] as const)
      await db()
        .insert(listingReveals)
        .values({
          id,
          listingId: active,
          viewerId: other.id,
          sellerId: s.id,
          revealDay: ago(days * DAY)
            .toISOString()
            .slice(0, 10),
          createdAt: ago(days * DAY),
        });

    const needles = [t.title, t.description, t.business, t.address];
    expect((await piiHits(needles)).length).toBeGreaterThanOrEqual(needles.length);

    const support = await admin("support");
    const opened = await openCustomerDataRequest(support, {
      userId: s.id,
      kind: "deletion",
      ip: IP,
    });
    const owner = await admin("owner");
    const generation = () => cacheRedis().get(cacheKey("market-feed:generation"));
    const cachedBefore = await generation();
    const result = await runCustomerEraseJob({ requestId: opened.request.id }, owner);
    expect(result).toMatchObject({ erased: true });
    // The Market's cached visitor pages drop the erased seller at once (security review L6).
    expect(await generation()).not.toBe(cachedBefore);
    // Their five ready listing photos' files (two published, one on an ended listing, a released and a loose one).
    expect("files" in result && result.files).toBe(5);

    expect(await db().select().from(listings).where(eq(listings.sellerId, s.id))).toEqual([]);
    expect(
      await db()
        .select()
        .from(listingPhotos)
        .where(inArray(listingPhotos.listingId, [active, ended])),
    ).toEqual([]);
    expect(
      await db()
        .select()
        .from(userBlocks)
        .where(
          sql`${userBlocks.blockerId} = ${s.id}::uuid OR ${userBlocks.blockedId} = ${s.id}::uuid`,
        ),
    ).toEqual([]);
    expect(
      await db().select().from(marketplaceSellers).where(eq(marketplaceSellers.userId, s.id)),
    ).toEqual([]);
    for (const p of [live, second, old, released, loose]) {
      expect(await uploadRow(p.id)).toMatchObject({ status: "discarded", reason: "erased" });
      expect(await filesGone(p), `photo ${p.id} files gone`).toBe(true);
    }
    // The upload still on its way can't be used: its URL has ended (the sweep deletes any object put since).
    expect((await uploadRow(issued)).expiresAt.getTime()).toBeLessThanOrEqual(Date.now());

    // Nothing of the listings' words is left anywhere.
    expect(await piiHits(needles)).toEqual([]);

    // Other people keep theirs: their listing and photo, their seller record, their other block. The erased
    // customer's reveal of their listing stays, pseudonymous, for its 12 months (DECISIONS 10 Dec, step F).
    expect(await listingExists(theirs)).toBe(true);
    expect(await uploadRow(theirPhoto.id)).toMatchObject({ status: "ready", releasedAt: null });
    expect(await filesThere(theirPhoto)).toBe(true);
    expect(
      await db().select().from(marketplaceSellers).where(eq(marketplaceSellers.userId, other.id)),
    ).toHaveLength(1);
    expect(
      await db()
        .select()
        .from(userBlocks)
        .where(and(eq(userBlocks.blockerId, other.id), eq(userBlocks.blockedId, third.id))),
    ).toHaveLength(1);
    expect(
      await db().select().from(listingReveals).where(eq(listingReveals.id, revealId)),
    ).toHaveLength(1);

    // The reveals of the erased customer's (now deleted) listing are still there, then follow the 12-month rule.
    const ofTheirs = async () =>
      (
        await db()
          .select({ id: listingReveals.id })
          .from(listingReveals)
          .where(eq(listingReveals.listingId, active))
      )
        .map((r) => r.id)
        .sort();
    expect(await ofTheirs()).toEqual([ofTheirsRecent, ofTheirsOld].sort());
    await runRetention(SCOPE);
    expect(await ofTheirs()).toEqual([ofTheirsRecent]);

    // A retry finds no files left to remove.
    expect(await removeErasedFiles(SCOPE, s.id)).toBe(0);
  }, 180_000);
});

describe("[P4-01] the customer's export carries their listing photos (DSAR, COMPLIANCE §2.7)", () => {
  const openPhone: OpenPhone = (_of, sealed) => `opened:${sealed.keyId}`;

  it("lists each listing's photo files in its row and puts the display variant of each in files/", async () => {
    const s = await seller();
    const first = await listing(s.id, { title: "Desk", createdAt: ago(3 * DAY) });
    const second = await listing(s.id, { title: "Lamp", createdAt: ago(2 * DAY) });
    const third = await listing(s.id, {
      title: "Chair",
      status: "sold",
      endedAt: ago(DAY),
      createdAt: ago(DAY + 60_000),
    });
    const a = await photo(s.id, first, { position: 0 });
    const b = await photo(s.id, first, { position: 1 });
    const c = await photo(s.id, third, { position: 0 });
    // Someone else's listing photo is never theirs.
    const other = await seller();
    await photo(other.id, await listing(other.id));

    const files = await readDsarFiles(SCOPE, s.id);
    const mine = files.filter((f) => f.path.startsWith("files/listing-photos/"));
    expect(mine).toEqual([
      { key: a.variants[1]!.key, path: listingPhotoPath(1, 1, "webp") },
      { key: b.variants[1]!.key, path: listingPhotoPath(1, 2, "webp") },
      { key: c.variants[1]!.key, path: listingPhotoPath(3, 1, "webp") },
    ]);
    expect(listingPhotoPath(3, 1, "webp")).toBe("files/listing-photos/listing-3-photo-1.webp");

    const data = await readDsarData(SCOPE, s.id, openPhone);
    expect(
      (data.marketplace_listings ?? []).map((r) => [r.title, r.photos, r.photo_files]),
    ).toEqual([
      ["Desk", 2, `${listingPhotoPath(1, 1, "webp")}; ${listingPhotoPath(1, 2, "webp")}`],
      ["Lamp", 0, null],
      ["Chair", 1, listingPhotoPath(3, 1, "webp")],
    ]);
    expect(second).toBeDefined();
    // No internal id reaches a path.
    for (const f of mine)
      for (const id of [first, third, a.id, b.id, c.id]) expect(f.path).not.toContain(id);
  }, 60_000);

  it("the export zip holds those files, byte for byte", async () => {
    const s = await seller();
    const id = await listing(s.id, { title: "Mirror" });
    const p = await photo(s.id, id);
    const opened = await requestOwnDataExport(s.scope, { ip: IP });
    const ran = await runDsarExportJob({ requestId: opened.request.id }, s.scope);
    expect(ran).toMatchObject({ files: 1 });
    const got = await privateStorage.get(dsarFileKey({ userId: s.id, id: opened.request.id }));
    if (!got) throw new Error("no export file");
    const zip = unzipSync(new Uint8Array(got.body));
    const path = listingPhotoPath(1, 1, "webp");
    expect(Object.keys(zip)).toContain(path);
    const stored = await privateStorage.get(p.variants[1]!.key);
    expect(Buffer.from(zip[path]!)).toEqual(Buffer.from(stored!.body));
    expect(new TextDecoder().decode(zip["about.txt"])).toContain("listing photos");
  }, 60_000);
});
