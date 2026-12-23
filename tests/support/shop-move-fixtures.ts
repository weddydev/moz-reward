import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type SQL, sql } from "drizzle-orm";
import sharp from "sharp";
import { expect } from "vitest";
import { newId } from "@/lib/id";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { uploads } from "@/server/db/schema";
import { processImage } from "@/server/images/process";
import { variantKeys } from "@/server/images/variant-keys";
import { storage } from "@/server/integrations/storage";
import { readMoveSource } from "@/server/repos/shop-move";
import {
  type ArchiveEntry,
  type ArchiveHeader,
  openArchive,
  sealArchive,
} from "@/server/shop-move/archive";
import { INSERT_ORDER, type MovedKey } from "@/server/shop-move/plan";
import type { Row } from "@/server/shop-move/transform";
import { makeOffer, setCustomerPhone } from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { makeApplication } from "./billing";
import { everything, type Production, withImportRole } from "./shop-move";
import { shopMoveMain } from "../../scripts/lib/shop-move-main";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setShopPlan,
} from "../fixtures/factories";

/**
 * The shop move's fixtures and runs (T-34; docs/plans/fu-B-p601tool.md), shared by its integration tests: a shop that
 * may move, the CLI with every printed line scanned for the people's details, and a forged archive. Generated people.
 */
export const KEY = randomBytes(32);
const TEST = systemScope("shop-move test");
const HOUR = 3_600_000;
export const LAUNCH = new Date(Date.now() + 24 * HOUR).toISOString();

// ── Staging's side ────────────────────────────────────────────────────────────────────────────────────────────
export const force = (...statements: SQL[]): Promise<void> =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    for (const s of statements) await tx.execute(s);
  });
export const SECRETS = new Set<string>();

export async function person(label: string, phone?: string) {
  const name = `Zoë ${label} O’Brien`;
  const user = await makeUser({
    name,
    email: `${label}.${newId()}@people.invalid`,
    password: null,
  });
  const profile = await makeCustomerProfile(user.id, {
    fullName: name,
    birthdayDay: 3,
    birthdayMonth: 4,
  });
  if (phone) await setCustomerPhone(user.id, phone);
  for (const s of [name, user.email, profile.memberId, phone ?? name]) SECRETS.add(s);
  return { ...user, name, memberId: profile.memberId, phone: phone ?? null };
}
export const suspend = (shopId: string): Promise<void> =>
  force(
    sql`UPDATE shops SET status = 'suspended' WHERE id = ${shopId}`,
    sql`INSERT INTO shop_suspensions (id, shop_id, suspended_at, suspended_by, reason)
        VALUES (${newId()}, ${shopId}, now() - interval '1 hour', ${newId()}, 'Suspended for the move.')`,
  );

/** A UK shop, its owner and one member with one approved visit; suspended, ready to move. */
export async function movable(
  opts: { trading?: boolean; member?: Awaited<ReturnType<typeof person>> } = {},
) {
  const shop = await makeShop({
    addressLine1: "1 High Street",
    town: "Camden",
    postcode: "NW1 7JR",
    phone: "+442079460958",
    socialLinks: { instagram: "https://www.instagram.com/brewandbloom" },
    quickPicks: [{ label: "Flat white", pricePence: 380 }],
  });
  const owner = await person("owner");
  await makeStaff(shop.id, owner.id, "owner");
  await makeProgramme(shop.id, 1_000);
  await setShopPlan(shop.id, { type: "lifetime" });
  const application = await makeApplication({
    email: owner.email,
    payload: { phone: "+447911123459" },
  });
  await force(sql`UPDATE applications SET status = 'approved', shop_id = ${shop.id}, reviewed_at = now()
    WHERE id = ${application.id}`);
  const member = opts.member ?? (await person("member", "+447911123456"));
  const membership = await makeMembership(member.id, shop.id);
  await approvedVisit(membership, { amountPence: 450, items: ["Flat white"] });
  if (!opts.trading) await suspend(shop.id);
  return { shop, owner, member, membership, applicationId: application.id };
}

export async function* bytes(...parts: Buffer[]): AsyncGenerator<Buffer> {
  // Cut at odd places, as a pipe does: the key and the archive share the first chunks.
  const all = Buffer.concat(parts);
  for (let at = 0; at < all.length; at += 7_001)
    yield await Promise.resolve(all.subarray(at, at + 7_001));
}

export type Ran = { code: number; lines: string[]; out: Buffer };
export async function cli(
  argv: string[],
  over: { stdin?: Buffer; appEnv?: string; maintenance?: string } = {},
): Promise<Ran> {
  const lines: string[] = [];
  const chunks: Buffer[] = [];
  const code = await shopMoveMain(
    argv,
    { appEnv: over.appEnv ?? "test", release: undefined, maintenance: over.maintenance },
    {
      line: (text) => lines.push(text),
      stdin: bytes(over.stdin ?? Buffer.alloc(0)),
      stdout: (chunk) => {
        chunks.push(Buffer.from(chunk));
        return Promise.resolve();
      },
    },
    () => Promise.resolve(),
  );
  const printed = lines.join("\n");
  expect([...SECRETS].filter((s) => printed.includes(s))).toEqual([]);
  expect(printed).not.toContain(KEY.toString("hex"));
  expect(printed).not.toContain("@");
  return { code, lines, out: Buffer.concat(chunks) };
}

export async function exported(codes: string[], extra: string[] = []): Promise<Buffer> {
  const list = path.join(tmpdir(), `shop-list-${newId()}`);
  const ran = await cli(
    ["export", "--shops", codes.join(","), ...extra, "--commit", "--list", list],
    { stdin: KEY },
  );
  await rm(list, { force: true });
  expect(ran.lines.join("\n")).toContain("export: archive written");
  return ran.out;
}

/** The same archive with something changed inside, sealed again with the right key: a forged one. */
export async function resealed(
  file: Buffer,
  change: {
    rows?: Partial<Record<MovedKey, (row: Row) => Row | readonly Row[]>>;
    header?: Partial<ArchiveHeader>;
    more?: ArchiveEntry[];
    photos?: (photo: ArchiveEntry & { kind: "photo" }) => ArchiveEntry[];
    /** Rows of a table the archive has none of, at their place in the order. */
    add?: { table: MovedKey; rows: Row[] };
  },
): Promise<Buffer> {
  const schemaHash = await readMoveSource(TEST, async (s) => (await s.database()).schema);
  const entries: ArchiveEntry[] = [];
  let header: ArchiveHeader | undefined;
  for await (const e of openArchive(KEY, bytes(file), {
    environment: "test",
    systemId: "1",
    databaseOid: "1",
    release: "local",
    schema: schemaHash,
    now: new Date(),
  })) {
    if (e.kind === "header") header = e.header;
    else if (e.kind === "photo") entries.push(...(change.photos?.(e) ?? [e]));
    else if (e.kind === "rows")
      entries.push({
        ...e,
        rows: e.rows.flatMap((r): readonly Row[] => [change.rows?.[e.table]?.(r) ?? r].flat()),
      });
  }
  if (!header) throw new Error("no header");
  if (change.add) {
    const { table } = change.add;
    const at = entries.findIndex(
      (e) => e.kind === "photo" || INSERT_ORDER.indexOf(e.table) > INSERT_ORDER.indexOf(table),
    );
    entries.splice(at < 0 ? entries.length : at, 0, { kind: "rows", ...change.add });
  }
  const chunks: Buffer[] = [];
  await sealArchive(
    KEY,
    { ...header, ...change.header },
    [...entries, ...(change.more ?? [])],
    (c) => {
      chunks.push(c);
    },
  );
  return Buffer.concat(chunks);
}

// ── Production's side ─────────────────────────────────────────────────────────────────────────────────────────
export const digestOf = (ran: Ran): string =>
  ran.lines.find((l) => l.startsWith("expect "))?.slice("expect ".length) ?? "";
/** The import into `target()`, a second database, as the host script runs it. */
export function importsInto(target: () => Production) {
  const bare = (file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<Ran> =>
    target().use(() =>
      cli(["import", "--launch-at", launch, ...argv], { stdin: Buffer.concat([KEY, file]) }),
    );
  const run = (file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<Ran> =>
    withImportRole(target().name, () => bare(file, argv, launch));
  /** A dry run, then the real import with its digest, as the host script does. */
  async function moved(file: Buffer): Promise<Ran> {
    const dry = await run(file);
    expect(dry.lines.join("\n")).toContain("dry run, nothing written");
    const real = await run(file, ["--commit", "--expect", digestOf(dry)]);
    expect(real.lines.join("\n")).toContain("import: done");
    expect(real.code).toBe(0);
    return real;
  }
  /** The import is refused: nothing changed anywhere, no role left; returns what it said. */
  async function refused(file: Buffer, argv: string[] = [], launch = LAUNCH): Promise<string> {
    const before = await everything(target().owner);
    const ran = await run(file, argv, launch);
    expect(ran.lines.join("\n")).not.toContain("import: d");
    expect(ran.code).toBe(1);
    expect(await everything(target().owner)).toEqual(before);
    return ran.lines.join("\n");
  }
  return { bare, run, moved, refused };
}

// ── Photos ────────────────────────────────────────────────────────────────────────────────────────────────────
export type Photo = { readonly id: string; readonly variants: readonly UploadVariant[] };
export const photoFolder = (shopId: string): string => `public/shops/${shopId}/`;

/** A picture through the app's own pipeline, stored and ready. `shade` makes it another picture. */
export async function makePhoto(
  shopId: string,
  purpose: "logo" | "cover" | "gallery" | "reward" | "offer_banner",
  shade = "#c96a2b",
): Promise<Photo> {
  const id = newId();
  const png = await sharp({ create: { width: 160, height: 90, channels: 3, background: shade } })
    .png()
    .toBuffer();
  const { variants: made } = await processImage(png, "image/png", purpose);
  const keys = variantKeys(variantPrefixOf({ id, shopId, purpose }), made);
  const variants = made.map(({ format, width, height }, i) => ({
    format,
    width,
    height,
    key: keys[i] ?? "",
  }));
  for (const [i, v] of made.entries())
    await storage.put(keys[i] ?? "", v.body, `image/${v.format}`);
  const at = new Date();
  await db().insert(uploads).values({
    id,
    shopId,
    purpose,
    contentType: "image/png",
    size: png.length,
    status: "ready",
    expiresAt: at,
    etag: '"e"',
    submittedAt: at,
    processedAt: at,
    attachedAt: at,
    variants,
  });
  return { id, variants };
}

/** Gives a shop a logo, a cover, a gallery picture, a reward picture and a draft offer's banner. */
export async function addPhotos(shopId: string) {
  const logo = await makePhoto(shopId, "logo");
  const cover = await makePhoto(shopId, "cover");
  const gallery = await makePhoto(shopId, "gallery");
  const reward = await makePhoto(shopId, "reward");
  const banner = await makePhoto(shopId, "offer_banner");
  const imageKey = reward.variants[0]?.key ?? "";
  await force(
    sql`UPDATE shops SET logo_upload_id = ${logo.id}, logo_url = 'https://cdn.staging.invalid/l.webp',
      cover_upload_id = ${cover.id}, cover_url = 'https://cdn.staging.invalid/c.webp' WHERE id = ${shopId}`,
    sql`INSERT INTO shop_gallery (id, shop_id, upload_id, position) VALUES (${newId()}, ${shopId}, ${gallery.id}, 0)`,
    sql`UPDATE loyalty_programs SET main_reward_upload_id = ${reward.id},
      main_reward = main_reward || jsonb_build_object('imageKey', ${imageKey}::text) WHERE shop_id = ${shopId}`,
  );
  await makeOffer(shopId, { bannerUploadId: banner.id });
  return { logo, cover, gallery, reward, banner };
}

/** Every file under the shop's folder, by key. */
export async function filesOf(shopId: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  for (const key of await storage.list(photoFolder(shopId), 1000)) {
    const file = await storage.get(key);
    if (file) out.set(key, file.body);
  }
  return out;
}
