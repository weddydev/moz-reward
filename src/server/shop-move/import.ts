import "server-only";
import { createHash } from "node:crypto";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { z } from "zod";
import { newId } from "@/lib/id";
import { displayVariant } from "@/lib/uploads";
import type { SystemScope } from "@/server/authz/scope";
import * as schema from "@/server/db/schema";
import { publicImageUrl } from "@/server/images/cdn";
import {
  fixedPeople,
  type HereAlready,
  type MoveTarget,
  unusableToken,
  writeMoveTarget,
} from "@/server/repos/shop-move-import";
import type { Keyring } from "@/server/security/field-crypto";
import { findIntegrityIssues } from "@/server/services/integrity-checks";
import { appRules } from "./app-rules";
import {
  type ArchiveHeader,
  type ArchiveSummary,
  type ArchiveTarget,
  openArchive,
} from "./archive";
import { type PhotoWriter, photoWriter } from "./photo-files";
import { checkPhotoFiles, type MovedPhoto, movedPhoto } from "./photos";
import { CARRIED_REFUSAL, INSERT_ORDER, MOVE_PLAN, type MovedKey, type MoveRule } from "./plan";
import { ImportRefused, type Refusal, refuseOn } from "./refusals";
import { isLoadShop, isSeededShop, LOAD_EMAIL_LIKE, LOAD_ID_LIKE } from "./seeded";
import { erasedHere, type ImportContext, importRow, type Row, utcOf } from "./transform";
import { badValue, checkValues } from "./values";

/**
 * TEMPORARY (T-34, removed after P6-01). The import of an archive into production (fu-B-p601tool step D; plan §2, §4,
 * §6). Everything happens in one transaction. A dry run does all of it too and then rolls back, so it finds what the
 * real run would. The photos' files are written to the bucket before the commit, each only where there is none; a run
 * that ends any other way takes them away again, and `clean-files` those of a killed one. Rows are written as they stream in, before the archive's end is known to be there: nothing commits
 * until the `end` entry, the closing checks and the digest have passed.
 *
 * The archive is untrusted: each row's values must fit their columns (`values.ts`), pass the app's own rules
 * (`app-rules.ts`) and point only at rows of the same archive, and the export's refusals are repeated here.
 */
export type ImportRequest = {
  readonly runKey: Buffer;
  readonly archive: AsyncIterable<Uint8Array>;
  readonly environment: ArchiveTarget["environment"];
  readonly release: string;
  /** Production's own keys. */
  readonly keyring: Keyring;
  readonly blindIndexKey: Buffer;
  /** When the shops open here: open rewards get the time from their suspension until then. */
  readonly launchAt: Date;
  /** Null: a dry run. `expect` is the digest the dry run printed. */
  readonly commit: { readonly expect: string } | null;
  readonly now?: Date;
  /** Told what a failed run couldn't take away. */
  readonly warn?: (line: string) => void;
};
export type ImportReport =
  | { readonly state: "already-imported"; readonly shops: number }
  | {
      readonly state: "done" | "dry-run";
      readonly shops: number;
      /** Moving in full, `alreadyHere` among them. */
      readonly people: number;
      readonly excluded: number;
      readonly alreadyHere: number;
      readonly photos: number;
      /** Rows written per table. */
      readonly tables: Readonly<Record<string, number>>;
      readonly expect: string;
    };

const MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PAST_MS = 5 * 60 * 1000;

/** One name for this archive with this launch time (plan §9): the archive's own digest doesn't know the time. */
export const expectDigest = (archive: string, launchAt: Date): string =>
  createHash("sha256")
    .update(`moz-rewards/shop-move/expect/v1\n${archive}\n${launchAt.toISOString()}`)
    .digest("hex");

/** Ends a dry run's transaction. */
class RolledBack extends Error {
  constructor(readonly report: ImportReport) {
    super("dry run: rolled back");
  }
}

// ── Rows that point at rows ───────────────────────────────────────────────────────────────────────────────────
type Parent = { readonly column: string; readonly table: MovedKey };
const MOVED = INSERT_ORDER.filter((t): t is MovedKey => MOVE_PLAN[t].how === "move");
const keyOf = new Map(MOVED.map((t) => [schema[t] as unknown, t]));
/** Ids the schema gives no foreign key, or only the migrations do. */
const BY_NAME = {
  shopId: "shops",
  userId: "users",
  membershipId: "memberships",
  requestId: "pointRequests",
  receiptId: "receipts",
  uploadId: "uploads",
  logoUploadId: "uploads",
  coverUploadId: "uploads",
  mainRewardUploadId: "uploads",
  bannerUploadId: "uploads",
} as const;
/** Every column that names a moved row: the schema's foreign keys, and the ids that have none. */
const PARENTS = new Map<MovedKey, readonly Parent[]>(
  MOVED.map((table) => {
    const rule: MoveRule = MOVE_PLAN[table];
    const byColumn = new Map<string, MovedKey>();
    for (const [column, parent] of Object.entries(BY_NAME))
      if (Object.hasOwn(rule.columns, column)) byColumn.set(column, parent);
    for (const fk of getTableConfig(schema[table]).foreignKeys) {
      const { columns, foreignColumns, foreignTable } = fk.reference();
      const parent = keyOf.get(foreignTable);
      // A key over several columns names the row by its id; the others (the shop's) are compared below.
      const at = foreignColumns.findIndex(
        (c) => c === foreignTable["id" as keyof typeof foreignTable],
      );
      const column = Object.entries(getTableColumns(schema[table])).find(
        ([, c]) => c === columns[at],
      );
      if (parent && column) byColumn.set(column[0], parent);
    }
    return [table, [...byColumn].map(([column, parent]) => ({ column, table: parent }))];
  }),
);

/** The rows of the archive so far, by table and id, with the shop and the person each belongs to. */
function closedWorld() {
  type Known = { readonly shop: string | null; readonly user: string | null };
  const known = new Map<MovedKey, Map<string, Known>>(MOVED.map((t) => [t, new Map()]));
  const later: { table: MovedKey; row: Row; parent: Parent }[] = [];
  const check = (table: MovedKey, row: Row, { column, table: parent }: Parent) => {
    const id = row[column] ?? null;
    if (id === null) return;
    const found = known.get(parent)?.get(id);
    if (!found) throw badValue(table, column, row, "names a row that isn't in the archive");
    const shop = table === "shops" ? row["id"] : row["shopId"];
    if (parent !== "users" && shop != null && found.shop !== null && found.shop !== shop)
      throw badValue(table, column, row, "names a row of another shop");
    const user = row["userId"];
    if (parent !== "users" && user != null && found.user !== null && found.user !== user)
      throw badValue(table, column, row, "names a row of another person");
  };
  return {
    add(table: MovedKey, row: Row) {
      const rule: MoveRule = MOVE_PLAN[table];
      for (const parent of PARENTS.get(table) ?? [])
        // Filled after the inserts: the photo's own row comes later in the archive.
        if (rule.columns[parent.column]?.update) later.push({ table, row, parent });
        else check(table, row, parent);
      const id = row["id"] ?? null;
      if (id !== null)
        known.get(table)?.set(id, {
          shop: table === "shops" ? id : (row["shopId"] ?? null),
          user: row["userId"] ?? null,
        });
    },
    end() {
      for (const { table, row, parent } of later) check(table, row, parent);
    },
  };
}

// ── The run ───────────────────────────────────────────────────────────────────────────────────────────────────
type Person = { readonly email: string; readonly excluded: boolean };
type Waiting = { readonly photo: MovedPhoto; readonly files: Map<string, Buffer> };
type Owner = { readonly createdAt: string; readonly id: string; readonly userId: string };

const isSeededPerson = (id: string, email: string): boolean =>
  fixedPeople().has(id) ||
  id.startsWith(LOAD_ID_LIKE.slice(0, -1)) ||
  email.toLowerCase().endsWith(LOAD_EMAIL_LIKE.slice(1));

/** What the import knows of the archive and has written, table by table. */
class Run {
  readonly #target: MoveTarget;
  readonly #ctx: ImportContext;
  readonly #writer: PhotoWriter;
  readonly #rules = appRules();
  readonly #world = closedWorld();
  readonly #people = new Map<string, Person>();
  readonly #withoutShop = new Set<string>();
  readonly #codes = new Map<string, string>();
  readonly #applications = new Map<string, string[]>();
  readonly #owners = new Map<string, Owner>();
  readonly #receipts = new Map<string, number>();
  readonly #photos = new Map<string, MovedPhoto>();
  readonly #photoOf = new Map<string, string>();
  /** Photos whose files aren't all here yet, by upload. */
  readonly #waiting = new Map<string, Waiting>();
  readonly #withPhotos: Row[] = [];
  #here: ReadonlyMap<string, HereAlready> = new Map();
  readonly written: Record<string, number> = {};
  alreadyHere = 0;
  photos = 0;

  constructor(target: MoveTarget, writer: PhotoWriter, ctx: Omit<ImportContext, "photoUrl">) {
    this.#target = target;
    this.#writer = writer;
    // A shop's row comes before its photos': the addresses are filled in at the end, when every file is there.
    this.#ctx = {
      ...ctx,
      photoUrl: (id) => {
        const shown = displayVariant(this.#photos.get(id)?.variants ?? []);
        return shown ? publicImageUrl(shown.key) : "";
      },
    };
  }
  get people(): readonly Person[] {
    return [...this.#people.values()];
  }

  async #write(table: Parameters<MoveTarget["insert"]>[0], rows: readonly Row[]): Promise<void> {
    for (const row of rows) checkValues(table, row);
    await this.#target.insert(table, rows);
    this.#count(table, rows.length);
  }
  #count(table: string, n: number): void {
    if (n > 0) this.written[table] = (this.written[table] ?? 0) + n;
  }

  async rows(table: MovedKey, archived: readonly Row[]): Promise<void> {
    refuseOn(this.#refusals(table, archived));
    const ready = archived.map((row) => ({ row, ...importRow(table, row, this.#ctx) }));
    // Before anything reads into them: the archived row, except the plain phone and the columns made here.
    for (const { insert, update } of ready) checkValues(table, { ...insert, ...update });
    this.#rules.rows(table, archived);
    for (const row of archived) this.#world.add(table, row);
    refuseOn(await this.#notice(table, archived));

    const wanted = ready.flatMap(({ row, insert, update }) => {
      const kept = this.#fitsHere(table, row);
      if (!kept) return [];
      const changed = kept === row ? { insert, update } : importRow(table, kept, this.#ctx);
      return [{ row: kept, ...changed }];
    });
    refuseOn(
      await this.#target.conflicts(
        table,
        wanted.map((w) => w.row),
      ),
    );
    await this.#write(
      table,
      wanted.map((w) => w.insert),
    );
    if (table === "rewards")
      await this.#target.update(
        table,
        wanted.map((w) => ({ id: w.row["id"] ?? null, ...w.update })),
      );
    // A shop without photos has nothing to fill in, and an update would only move its `updated_at`.
    if (table === "shops")
      this.#withPhotos.push(
        ...archived.filter((r) => r["logoUploadId"] !== null || r["coverUploadId"] !== null),
      );
    await this.#fresh(
      table,
      wanted.map((w) => w.row),
    );
  }

  /** One file of the archive. A photo is checked, and written, when its last file is here. */
  async photo(key: string, bytes: Buffer): Promise<void> {
    const id = this.#photoOf.get(key) ?? "";
    const waiting = this.#waiting.get(id);
    if (!waiting) throw new ImportRefused("a photo file that no upload names");
    waiting.files.set(key, bytes);
    const { photo, files } = waiting;
    if (files.size < photo.variants.length) return;
    this.#waiting.delete(id);
    await this.#target.keepAlive();
    const wrong = await checkPhotoFiles(photo, files);
    if (wrong !== null) throw new ImportRefused(`uploads.variants: ${wrong} (row ${id})`);
    for (const v of photo.variants)
      await this.#writer.place(v.key, files.get(v.key) ?? Buffer.alloc(0), `image/${v.format}`);
    this.photos += files.size;
  }

  /** The export's refusals that a row alone can show. */
  #refusals(table: MovedKey, rows: readonly Row[]): Refusal[] {
    const out: Refusal[] = [];
    for (const row of rows) {
      const id = row["id"] ?? "";
      if (table === "shops") {
        const code = row["shopCode"] ?? "";
        const shop = { id, slug: row["slug"] ?? "", shopCode: code };
        if (row["country"] !== "GB") out.push({ kind: "shop-not-uk", id: code });
        if (isSeededShop(shop)) out.push({ kind: "shop-seeded", id: code });
        if (isLoadShop(shop)) out.push({ kind: "shop-load-test", id: code });
      }
      if (table === "applications" && row["country"] !== "GB")
        out.push({ kind: "shop-not-uk", id: this.#codes.get(row["shopId"] ?? "") ?? "" });
      if (table === "users" && row["erasedAt"] === null && isSeededPerson(id, row["email"] ?? ""))
        out.push({ kind: "user-seeded", id });
    }
    // A code or an id is printed: only one in the right form.
    return out.map((r) => (/^[\w-]{1,36}$/.test(r.id) ? r : { ...r, id: "(no code)" }));
  }

  /** Remembers what the closing checks need, and finds who is here already. */
  async #notice(table: MovedKey, rows: readonly Row[]): Promise<Refusal[]> {
    const at = (row: Row, column: string) => row[column] ?? "";
    if (table === "users") {
      const here = await this.#target.peopleHere(rows.map((r) => at(r, "id")));
      this.#here = new Map([...this.#here, ...here]);
      const differ: Refusal[] = [];
      for (const row of rows) {
        const id = at(row, "id");
        const found = here.get(id);
        if (this.#people.has(id)) throw badValue(table, "id", row, "a person is in it twice");
        const excluded = row["erasedAt"] !== null || found?.erased === true;
        this.#people.set(id, { email: at(row, "email"), excluded });
        // A tombstone needs no tie: the team row of someone left out stays behind (plan §5), and nothing of it names them.
        if (row["erasedAt"] === null) this.#withoutShop.add(id);
        if (!found) continue;
        // Their history would join the account they have here, which is what leaving them out must prevent.
        if (row["erasedAt"] !== null && !found.erased)
          differ.push({ kind: "user-left-out-here", id });
        if (!excluded) this.alreadyHere += 1;
        const same = found.email.toLowerCase() === at(row, "email").toLowerCase();
        if (!excluded && !same) differ.push({ kind: "user-email-differs", id });
      }
      return differ;
    }
    for (const row of rows) {
      const shop = at(row, "shopId");
      if (table === "shops") this.#codes.set(at(row, "id"), at(row, "shopCode"));
      if (table === "uploads") {
        const photo = movedPhoto(row);
        if (typeof photo === "string")
          throw badValue(table, photo, row, "not a photo of the shop that can move");
        this.#photos.set(photo.id, photo);
        this.#waiting.set(photo.id, { photo, files: new Map() });
        for (const { key } of photo.variants) this.#photoOf.set(key, photo.id);
      }
      if (table === "loyaltyPrograms") {
        const picture = REWARD_PICTURE.parse(JSON.parse(at(row, "mainReward"))).imageKey;
        if (picture !== undefined && this.#photoOf.get(picture) !== row["mainRewardUploadId"])
          throw badValue(table, "mainReward", row, "its picture isn't one of the upload's files");
      }
      if (table === "memberships" || table === "shopStaff")
        this.#withoutShop.delete(at(row, "userId"));
      if (table === "applications") {
        if (row["status"] !== "approved") throw badValue(table, "status", row, "not approved");
        this.#applications.set(shop, [...(this.#applications.get(shop) ?? []), at(row, "email")]);
      }
      // The archived row says who was active; what is written never does.
      if (table === "shopStaff" && row["role"] === "owner" && row["active"] === "true") {
        const userId = at(row, "userId");
        const owner = { createdAt: at(row, "createdAt"), id: at(row, "id"), userId };
        const best = this.#owners.get(shop);
        const earlier = !best || order(owner) < order(best);
        if (this.#people.get(userId)?.excluded === false && earlier) this.#owners.set(shop, owner);
      }
      if (table === "receipts") {
        const next = (this.#receipts.get(shop) ?? 0) + 1;
        if (row["number"] !== String(next))
          throw badValue(table, "number", row, "a shop's receipts must run from 1 without a gap");
        this.#receipts.set(shop, next);
      }
    }
    if (table !== "shops") return [];
    const here = await this.#target.shopsHere(rows.map((r) => at(r, "id")));
    return here.map(({ id }) => ({ kind: "shop-here", id: this.#codes.get(id) ?? id }));
  }

  /**
   * The row as it may be written, or null when it isn't: what production holds of a person already here is newer and
   * stays, and someone erased here is never brought back.
   */
  #fitsHere(table: MovedKey, row: Row): Row | null {
    const rule: MoveRule = MOVE_PLAN[table];
    if (rule.person === "none") return row;
    if (table === "applications") return row;
    const person = this.#here.get(row[table === "users" ? "id" : "userId"] ?? "");
    if (!person) return row;
    if (table === "users") return null;
    if (table === "customerProfiles") return person.erased || person.profile ? null : row;
    if (table === "ageRefusals" && person.ageRefusal) return null;
    if (table === "notificationPreferences" && person.preferences) return null;
    return person.erased ? erasedHere(table, row) : row;
  }

  /** The rows made here that belong to the ones just written (plan §3 "Written fresh"). */
  async #fresh(table: MovedKey, rows: readonly Row[]): Promise<void> {
    const wording = {
      wordingVersion: CARRIED_REFUSAL.version,
      wordingHash: CARRIED_REFUSAL.hash,
      actorId: null,
    };
    if (table === "memberships")
      await this.#write(
        "marketingConsents",
        rows
          .filter((r) => r["marketingOptIn"] === "false")
          .map((r) => ({
            id: newId(),
            membershipId: r["id"] ?? null,
            userId: r["userId"] ?? null,
            shopId: r["shopId"] ?? null,
            optedIn: "false",
            source: "settings",
            ...wording,
          })),
      );
    if (table === "notificationPreferences")
      await this.#write(
        "notificationCategoryConsents",
        rows.flatMap((r) =>
          (["offers", "rewards", "reminders"] as const)
            .filter((category) => r[category] === "false")
            .map((category) => ({
              id: newId(),
              userId: r["userId"] ?? null,
              category,
              enabled: "false",
              ...wording,
            })),
        ),
      );
  }

  /** After the last frame: what only the whole archive can show, then the rows that depend on it. */
  async close(shops: ArchiveHeader["shops"]): Promise<void> {
    this.#world.end();
    this.#rules.end();
    for (const id of this.#waiting.keys())
      throw new ImportRefused(`uploads.variants: a photo is missing a file (row ${id})`);
    const refusals: Refusal[] = [...this.#withoutShop].map((id) => ({ kind: "user-no-shop", id }));
    for (const { id } of shops) {
      const no = (kind: Refusal["kind"]) => refusals.push({ kind, id: this.#codes.get(id) ?? id });
      const [email, second] = this.#applications.get(id) ?? [];
      if (email === undefined || second !== undefined) no("shop-no-application");
      else if (!this.people.some((p) => !p.excluded && p.email.toLowerCase() === email))
        no("shop-application-address");
      if (!this.#owners.has(id)) no("shop-no-owner");
    }
    refuseOn(refusals);
    await this.#target.update(
      "shops",
      this.#withPhotos.map((row) => {
        const { update } = importRow("shops", row, this.#ctx);
        checkValues("shops", update);
        return { id: row["id"] ?? null, ...update };
      }),
    );
    for (const [shop, last] of this.#receipts) {
      await this.#target.countReceipts(shop, last);
      this.#count("shopReceiptCounters", 1);
    }
    await this.#write(
      "staffInvites",
      [...this.#owners].map(([shopId, owner]) => ({
        id: newId(),
        shopId,
        email: this.#people.get(owner.userId)?.email.toLowerCase() ?? null,
        role: "owner",
        perAwardLimit: null,
        tokenHash: unusableToken(),
        invitedBy: null,
      })),
    );
  }
}
/** Longest-serving first. A UTC text sorts by time. */
const order = (o: Owner): string => `${o.createdAt} ${o.id}`;
/** The reward's shape is `app-rules.ts`'s, which has passed. */
const REWARD_PICTURE = z.object({ imageKey: z.string().max(300).optional() });

async function refuseIssues(scope: SystemScope, target: MoveTarget, shopIds: string[]) {
  const { found } = await findIntegrityIssues(scope, { within: target.within(shopIds) });
  const lines = [...found].flatMap(([check, issues]) => {
    const some = issues.slice(0, 5).map((i) => i.entityId);
    return issues.length > 0 ? [`${check} ${String(issues.length)} (${some.join(", ")})`] : [];
  });
  if (lines.length > 0)
    throw new ImportRefused(`the data doesn't add up, so it was rolled back: ${lines.join("; ")}`);
}

/** Null when every shop is here from an earlier import: then there is nothing to do. */
async function shopsToImport(target: MoveTarget, header: ArchiveHeader): Promise<string[] | null> {
  const ids = header.shops.map((s) => s.id);
  const imported = (await target.shopsHere(ids)).filter((s) => s.imported);
  if (imported.length === ids.length) return null;
  refuseOn(imported.map((s) => ({ kind: "shop-imported", id: s.code })));
  return ids;
}

async function runImport(
  scope: SystemScope,
  request: ImportRequest,
  target: MoveTarget,
  writer: PhotoWriter,
): Promise<ImportReport> {
  const { launchAt, commit } = request;
  let run: Run | undefined;
  let header: ArchiveHeader | undefined;
  let end: ArchiveSummary | undefined;
  const { systemId, databaseOid, schema: columns } = target.database;
  for await (const entry of openArchive(request.runKey, request.archive, {
    environment: request.environment,
    systemId,
    databaseOid,
    release: request.release,
    schema: columns,
    now: request.now ?? new Date(),
  })) {
    if (entry.kind === "header") {
      header = entry.header;
      if ((await shopsToImport(target, header)) === null)
        return { state: "already-imported", shops: header.shops.length };
      run = new Run(target, writer, {
        keyring: request.keyring,
        blindIndexKey: request.blindIndexKey,
        suspendedAt: new Map(header.shops.map((s) => [s.id, s.suspendedAt])),
        launchAt: utcOf(launchAt),
      });
    } else if (entry.kind === "photo") await run?.photo(entry.key, entry.bytes);
    else if (entry.kind === "rows") await run?.rows(entry.table, entry.rows);
    else end = entry;
  }
  if (!run || !header || !end) throw new ImportRefused("the archive has no end");
  const expect = expectDigest(end.digest, launchAt);
  if (commit && commit.expect !== expect)
    throw new ImportRefused(
      "--expect isn't the dry run's digest: another archive, or another launch time",
    );

  await run.close(header.shops);
  const shopIds = header.shops.map((s) => s.id);
  const excluded = run.people.filter((p) => p.excluded).length;
  const counts = {
    shops: shopIds.length,
    people: run.people.length - excluded,
    excluded,
    alreadyHere: run.alreadyHere,
    photos: run.photos,
  };
  const meta = {
    archiveHash: end.digest,
    launchAt: launchAt.toISOString(),
    // The whole archive's counts: a person can belong to more than one of its shops.
    ...counts,
    rows: Object.values(run.written).reduce((a, b) => a + b, 0),
  };
  for (const id of shopIds) await target.record(id, meta);
  await target.checkNow();
  await refuseIssues(scope, target, shopIds);
  const report = {
    state: commit ? "done" : "dry-run",
    ...counts,
    tables: { ...run.written, auditLogs: shopIds.length },
    expect,
  } as const;
  if (!commit) throw new RolledBack(report);
  return report;
}

/** Imports the archive, or (without `commit`) does everything and rolls it back. Throws when anything is wrong. */
export async function importShops(
  scope: SystemScope,
  request: ImportRequest,
): Promise<ImportReport> {
  const ahead = request.launchAt.getTime() - (request.now ?? new Date()).getTime();
  // Written so that an invalid time (NaN) is refused too.
  if (!(ahead >= -MAX_PAST_MS && ahead <= MAX_AHEAD_MS))
    throw new ImportRefused("the launch time has passed, or is more than 7 days away");
  try {
    return await writeMoveTarget(scope, async (target) => {
      const writer = photoWriter(request.commit !== null);
      try {
        return await runImport(scope, request, target, writer);
      } catch (e) {
        // In here nothing has committed. After it, a failed COMMIT may have: then the files stay, for `clean-files`.
        const left = await writer.undo();
        if (left > 0) request.warn?.(`photo files left behind ${String(left)}: run clean-files`);
        throw e;
      }
    });
  } catch (e) {
    if (e instanceof RolledBack) return e.report;
    throw e;
  }
}
