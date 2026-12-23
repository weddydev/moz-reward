import "server-only";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads";
import { INSERT_ORDER, MOVE_PLAN, type MovedKey, type MoveRule } from "./plan";
import { type Row, travels, UTC_TEXT } from "./transform";

/**
 * TEMPORARY (T-34, removed after P6-01). The sealed file that carries the shops from staging to production
 * (fu-B-p601tool; plan §7): personal data in the clear inside, so nothing here writes to disk or logs.
 *
 *   "MOZMOVE" + format digit | 32-byte salt | frames
 *   frame = last flag (1 byte) | length (4 bytes, big-endian) | AES-256-GCM ciphertext | 16-byte tag
 *   content = kind (1 byte) + header JSON · rows JSON · photo (2-byte key length, key, file) · trailer JSON
 *
 * The frame key is HKDF-SHA256 of the run key and the salt, so it seals one archive only and the frame number can be
 * the nonce. The frame number, the format and the last flag are authenticated: a frame that is changed, moved,
 * repeated, missing or from another archive fails its tag. Content is looked at only after its tag has passed.
 *
 * `openArchive` streams, so rows come out before the end is known to be there. **Nothing it yields counts until the
 * `end` entry**: the importer commits only after it.
 *
 * Errors say what is wrong and where (frame, table, column); never a value, a key or a parser's message.
 */
export const ARCHIVE_FORMAT = 1;
export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_AGE_MS = 24 * 60 * 60 * 1000;
/** Both containers run on one host: a header from further ahead than this means a wrong clock. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const KEY_BYTES = 32;
const SALT_BYTES = 32;
const TAG_BYTES = 16;
const HEAD_BYTES = 5;
/** The most content one frame may hold: a photo of the largest size, its key and the kind. */
export const MAX_FRAME_BYTES = MAX_UPLOAD_BYTES + 1024;
/** Rows are packed into frames of about this size. */
const ROWS_FRAME_BYTES = 1024 * 1024;
/** Longest single value (a receipt's `data` is the biggest there is). A longer one stops the export. */
export const MAX_VALUE_CHARS = 64 * 1024;
const NAME = "MOZMOVE";
const PREFIX = Buffer.from(`${NAME}${String(ARCHIVE_FORMAT)}`, "latin1");
const KEY_INFO = "moz-rewards/shop-move/archive/v1";
const KIND = { header: 1, rows: 2, photo: 3, trailer: 4 } as const;

export type ArchiveErrorKind =
  | "key"
  | "not-an-archive"
  | "version"
  | "cut-short"
  | "altered"
  | "too-large"
  | "content"
  | "expired"
  | "environment"
  | "same-database"
  | "release"
  | "schema";

export class ArchiveError extends Error {
  constructor(
    readonly kind: ArchiveErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "ArchiveError";
  }
}

// ── What it holds ─────────────────────────────────────────────────────────────────────────────────────────────
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SOURCE = z.strictObject({
  environment: z.enum(["local", "test", "staging"]),
  /** The cluster's system identifier and the database's OID: together they name one database. */
  systemId: z.string().max(20).regex(/^\d+$/),
  databaseOid: z.string().max(10).regex(/^\d+$/),
});
const HEADER = z.strictObject({
  format: z.literal(ARCHIVE_FORMAT),
  source: SOURCE,
  release: z
    .string()
    .max(64)
    .regex(/^[\w.-]+$/),
  /** Fingerprint of the source's columns. */
  schema: z
    .string()
    .max(64)
    .regex(/^[0-9a-f]{64}$/),
  createdAt: z.iso.datetime().max(30),
  shops: z
    .array(
      z.strictObject({
        id: z.string().max(36).regex(UUID),
        /** When it was suspended on staging for the move (Postgres text, UTC): the rewards' lost time (plan §6). */
        suspendedAt: z.string().max(40).regex(UTC_TEXT),
      }),
    )
    .min(1)
    .max(100)
    .refine((shops) => new Set(shops.map((s) => s.id)).size === shops.length),
});
export type ArchiveHeader = z.infer<typeof HEADER>;

export type ArchiveEntry =
  | { readonly kind: "rows"; readonly table: MovedKey; readonly rows: readonly Row[] }
  | { readonly kind: "photo"; readonly key: string; readonly bytes: Buffer };

export type ArchiveSummary = {
  /** Rows per table, in insert order. */
  readonly tables: Readonly<Partial<Record<MovedKey, number>>>;
  readonly photos: number;
  /** SHA-256 of the whole file (what `sha256sum` prints): names this archive and no other. */
  readonly digest: string;
};

export type OpenedEntry =
  | { readonly kind: "header"; readonly header: ArchiveHeader }
  | ArchiveEntry
  | ({ readonly kind: "end" } & ArchiveSummary);

/** Where the archive is being opened. */
export type ArchiveTarget = Omit<ArchiveHeader["source"], "environment"> & {
  readonly environment: ArchiveHeader["source"]["environment"] | "production";
  readonly release: string;
  readonly schema: string;
  readonly now: Date;
};

const MOVED = INSERT_ORDER.filter((t): t is MovedKey => MOVE_PLAN[t].how === "move");
const ROWS = z.strictObject({ table: z.enum(MOVED), rows: z.array(z.unknown()).min(1) });
const value = z.string().max(MAX_VALUE_CHARS).nullable();
/** Exactly the columns `exportRow` lets into the archive. */
const ROW = new Map(
  MOVED.map((table) => {
    const rule: MoveRule = MOVE_PLAN[table];
    const columns = Object.entries(rule.columns).flatMap(([c, cell]) => (travels(cell) ? [c] : []));
    return [table, z.strictObject(Object.fromEntries(columns.map((c) => [c, value])))];
  }),
);

function checkRow(table: MovedKey, row: unknown): Row {
  const schema = ROW.get(table);
  const checked = schema?.safeParse(row);
  if (checked?.success) return checked.data;
  // The path may quote a key that the archive made up: only a column of the plan is named.
  const column = checked?.error.issues[0]?.path[0];
  const known = typeof column === "string" && schema && Object.hasOwn(schema.shape, column);
  throw new ArchiveError(
    "content",
    `${table}${known ? `.${column}` : ""}: a row isn't in the planned form`,
  );
}

const PHOTO_KEY = /^public\/shops\/([^/]{36})\/([^/]{36})\/[\w-]{1,100}\.(?:avif|webp)$/;

/** Keeps count, and refuses what neither side may put in: another shop, its photo, a wrong order, a missing shop. */
function tally(header: ArchiveHeader) {
  const shops = new Set(header.shops.map((s) => s.id));
  const tables: Partial<Record<MovedKey, number>> = {};
  const photos = new Set<string>();
  const shopRows = new Set<string>();
  let reached = 0;
  return {
    rows(table: MovedKey, rows: readonly Row[]) {
      const at = MOVED.indexOf(table);
      if (at < reached || photos.size > 0)
        throw new ArchiveError("content", `${table}: rows out of order`);
      reached = at;
      tables[table] = (tables[table] ?? 0) + rows.length;
      if (table !== "shops") return;
      for (const { id } of rows) {
        if (!id || !shops.has(id) || shopRows.has(id))
          throw new ArchiveError(
            "content",
            "a shop's row isn't one the archive names, or is twice",
          );
        shopRows.add(id);
      }
    },
    photo(key: string, size: number) {
      const [, shop = "", upload = ""] = PHOTO_KEY.exec(key) ?? [];
      if (!shops.has(shop) || !UUID.test(upload))
        throw new ArchiveError("content", "a photo's key isn't a moved shop's");
      if (photos.has(key)) throw new ArchiveError("content", "a photo is in the archive twice");
      if (size === 0) throw new ArchiveError("content", "a photo is empty");
      if (size > MAX_UPLOAD_BYTES) throw new ArchiveError("too-large", "a photo is over 8 MB");
      photos.add(key);
    },
    /** The counts, once every named shop is there. An archive without rows ends here. */
    counts() {
      if (shopRows.size !== shops.size)
        throw new ArchiveError("content", "the archive doesn't hold exactly the shops it names");
      return { tables, photos: photos.size };
    },
  };
}

/** The last frame: the counts, and the SHA-256 of everything before it. The reader compares it whole. */
const trailerOf = (counts: Omit<ArchiveSummary, "digest">, sha256: string): Buffer =>
  Buffer.from(JSON.stringify({ ...counts, sha256 }), "utf8");

// ── Frames ────────────────────────────────────────────────────────────────────────────────────────────────────
function frameKey(runKey: Buffer, salt: Buffer): Buffer {
  if (runKey.length !== KEY_BYTES)
    throw new ArchiveError("key", `the archive key must be ${String(KEY_BYTES)} bytes`);
  return Buffer.from(hkdfSync("sha256", runKey, salt, KEY_INFO, KEY_BYTES));
}

function nonceOf(frame: number): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(frame), 4);
  return nonce;
}
const aadOf = (frame: number, last: boolean): Buffer =>
  Buffer.concat([PREFIX, nonceOf(frame), Buffer.of(last ? 1 : 0)]);

function sealFrame(key: Buffer, frame: number, last: boolean, content: Buffer): Buffer {
  if (content.length > MAX_FRAME_BYTES)
    throw new ArchiveError("too-large", `frame ${String(frame)}: over the size limit`);
  const cipher = createCipheriv("aes-256-gcm", key, nonceOf(frame), { authTagLength: TAG_BYTES });
  cipher.setAAD(aadOf(frame, last));
  const head = Buffer.alloc(HEAD_BYTES);
  head.writeUInt8(last ? 1 : 0, 0);
  head.writeUInt32BE(content.length, 1);
  return Buffer.concat([head, cipher.update(content), cipher.final(), cipher.getAuthTag()]);
}

function openFrame(key: Buffer, frame: number, last: boolean, sealed: Buffer): Buffer {
  const end = sealed.length - TAG_BYTES;
  const decipher = createDecipheriv("aes-256-gcm", key, nonceOf(frame), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(aadOf(frame, last));
  decipher.setAuthTag(sealed.subarray(end));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, end)), decipher.final()]);
  } catch {
    throw new ArchiveError(
      "altered",
      frame === 0
        ? "the archive doesn't open: wrong key, or it was altered"
        : `frame ${String(frame)}: altered, out of place or from another archive`,
    );
  }
}

// ── Writing ───────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Seals the entries under a new salt and hands the file to `write` piece by piece. Rows come table by table in insert
 * order, photos last. When it throws, what was written has no last frame, so it never opens to the end.
 */
export async function sealArchive(
  runKey: Buffer,
  about: Omit<ArchiveHeader, "format">,
  entries: AsyncIterable<ArchiveEntry> | Iterable<ArchiveEntry>,
  write: (chunk: Buffer) => Promise<void> | void,
): Promise<ArchiveSummary> {
  const checked = HEADER.safeParse({ ...about, format: ARCHIVE_FORMAT });
  if (!checked.success) throw new ArchiveError("content", "the header isn't in the planned form");
  const header = checked.data;
  const count = tally(header);
  const salt = randomBytes(SALT_BYTES);
  const key = frameKey(runKey, salt);
  const hash = createHash("sha256");
  let size = 0;
  let frame = 0;
  const put = async (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_ARCHIVE_BYTES) throw new ArchiveError("too-large", "the archive is over 256 MB");
    hash.update(chunk);
    await write(chunk);
  };
  const seal = (kind: number, content: Buffer) =>
    put(sealFrame(key, frame++, kind === KIND.trailer, Buffer.concat([Buffer.of(kind), content])));
  const sealRows = (table: MovedKey, rows: readonly string[]) =>
    seal(KIND.rows, Buffer.from(`{"table":"${table}","rows":[${rows.join(",")}]}`, "utf8"));

  try {
    await put(Buffer.concat([PREFIX, salt]));
    await seal(KIND.header, Buffer.from(JSON.stringify(header), "utf8"));
    for await (const entry of entries) {
      if (entry.kind === "photo") {
        count.photo(entry.key, entry.bytes.length);
        const length = Buffer.alloc(2);
        length.writeUInt16BE(entry.key.length);
        await seal(
          KIND.photo,
          Buffer.concat([length, Buffer.from(entry.key, "latin1"), entry.bytes]),
        );
        continue;
      }
      if (entry.rows.length === 0) continue;
      count.rows(entry.table, entry.rows);
      let batch: string[] = [];
      let bytes = 0;
      for (const row of entry.rows) {
        const text = JSON.stringify(checkRow(entry.table, row));
        const length = Buffer.byteLength(text);
        if (batch.length > 0 && bytes + length > ROWS_FRAME_BYTES) {
          await sealRows(entry.table, batch);
          batch = [];
          bytes = 0;
        }
        batch.push(text);
        bytes += length;
      }
      await sealRows(entry.table, batch);
    }
    const counts = count.counts();
    await seal(KIND.trailer, trailerOf(counts, hash.copy().digest("hex")));
    return { ...counts, digest: hash.digest("hex") };
  } finally {
    key.fill(0);
  }
}

// ── Reading ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Takes exact lengths from a stream; stops at the size limit and at an early end. */
function byteSource(input: AsyncIterable<Uint8Array>) {
  const chunks = input[Symbol.asyncIterator]();
  let held: Buffer[] = [];
  let have = 0;
  let total = 0;
  const fill = async (n: number): Promise<boolean> => {
    while (have < n) {
      const next = await chunks.next();
      if (next.done) return false;
      const chunk = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
      total += chunk.length;
      if (total > MAX_ARCHIVE_BYTES)
        throw new ArchiveError("too-large", "the archive is over 256 MB");
      held.push(chunk);
      have += chunk.length;
    }
    return true;
  };
  return {
    async take(n: number): Promise<Buffer> {
      if (!(await fill(n))) throw new ArchiveError("cut-short", "the archive is cut short");
      const [first] = held;
      const all = first && first.length >= n ? first : Buffer.concat(held);
      held = all === first ? [all.subarray(n), ...held.slice(1)] : [all.subarray(n)];
      have -= n;
      return all.subarray(0, n);
    },
    atEnd: async (): Promise<boolean> => !(await fill(1)),
    close: async (): Promise<void> => {
      await chunks.return?.();
    },
  };
}

/** Parses authenticated JSON. `JSON.parse` quotes its input in its message, so that error is dropped. */
function json(content: Buffer, frame: number): unknown {
  try {
    return JSON.parse(content.toString("utf8"));
  } catch {
    throw new ArchiveError("content", `frame ${String(frame)}: not in the planned form`);
  }
}

function openHeader(content: Buffer, target: ArchiveTarget): ArchiveHeader {
  const raw = json(content, 0);
  if (typeof raw === "object" && raw && "format" in raw && raw.format !== ARCHIVE_FORMAT)
    throw new ArchiveError("version", "the archive has a format this release doesn't know");
  const checked = HEADER.safeParse(raw);
  if (!checked.success) throw new ArchiveError("content", "the header isn't in the planned form");
  const header = checked.data;
  const { source } = header;
  const isLocal = (e: string) => e === "local" || e === "test";
  const allowed = isLocal(target.environment)
    ? isLocal(source.environment)
    : target.environment === "production" && source.environment === "staging";
  if (!allowed)
    throw new ArchiveError(
      "environment",
      `an archive from ${source.environment} can't go into ${target.environment}`,
    );
  if (source.systemId === target.systemId && source.databaseOid === target.databaseOid)
    throw new ArchiveError("same-database", "the archive comes from this same database");
  const age = target.now.getTime() - Date.parse(header.createdAt);
  // Written so that an invalid clock (NaN) is refused too.
  if (!(age <= MAX_ARCHIVE_AGE_MS))
    throw new ArchiveError("expired", "the archive is over 24 hours old");
  if (age < -MAX_CLOCK_SKEW_MS)
    throw new ArchiveError("expired", "the archive is dated in the future");
  if (header.release !== target.release)
    throw new ArchiveError("release", "the archive comes from another release");
  if (header.schema !== target.schema)
    throw new ArchiveError("schema", "the archive comes from a database with other columns");
  return header;
}

/**
 * Opens an archive for `target`: the header (checked before any later frame is read), the rows and photos, then
 * `end`. Any fault throws an `ArchiveError`, and then there is no `end`.
 */
export async function* openArchive(
  runKey: Buffer,
  input: AsyncIterable<Uint8Array>,
  target: ArchiveTarget,
): AsyncGenerator<OpenedEntry, void, undefined> {
  const source = byteSource(input);
  let key: Buffer | undefined;
  try {
    const hash = createHash("sha256");
    const prefix = await source.take(PREFIX.length);
    if (prefix.toString("latin1", 0, NAME.length) !== NAME)
      throw new ArchiveError("not-an-archive", "not a shop-move archive");
    if (!prefix.equals(PREFIX))
      throw new ArchiveError("version", "the archive has a format this release doesn't know");
    const salt = await source.take(SALT_BYTES);
    hash.update(prefix).update(salt);
    key = frameKey(runKey, salt);

    let count: ReturnType<typeof tally> | undefined;
    for (let frame = 0; ; frame++) {
      const at = `frame ${String(frame)}`;
      const head = await source.take(HEAD_BYTES);
      const flag = head.readUInt8(0);
      const length = head.readUInt32BE(1);
      if (flag > 1) throw new ArchiveError("altered", `${at}: altered`);
      // Before the bytes are read, so a forged length can't make this process hold them.
      if (length > MAX_FRAME_BYTES)
        throw new ArchiveError("too-large", `${at}: over the size limit`);
      const last = flag === 1;
      const sealed = await source.take(length + TAG_BYTES);
      const opened = openFrame(key, frame, last, sealed);
      const before = last ? hash.copy().digest("hex") : "";
      hash.update(head).update(sealed);
      const kind = opened[0];
      const content = opened.subarray(1);
      if (last !== (kind === KIND.trailer) || (kind === KIND.header) !== (frame === 0))
        throw new ArchiveError("content", `${at}: out of order`);

      if (!count) {
        const header = openHeader(content, target);
        count = tally(header);
        yield { kind: "header", header };
      } else if (kind === KIND.rows) {
        const batch = ROWS.safeParse(json(content, frame));
        if (!batch.success) throw new ArchiveError("content", `${at}: not in the planned form`);
        const { table } = batch.data;
        const rows = batch.data.rows.map((r) => checkRow(table, r));
        count.rows(table, rows);
        yield { kind: "rows", table, rows };
      } else if (kind === KIND.photo) {
        const start = content.length < 2 ? 2 : 2 + content.readUInt16BE(0);
        const bytes = content.subarray(start);
        const photoKey = content.toString("latin1", 2, start);
        count.photo(photoKey, bytes.length);
        yield { kind: "photo", key: photoKey, bytes };
      } else if (kind === KIND.trailer) {
        const counts = count.counts();
        if (!content.equals(trailerOf(counts, before)))
          throw new ArchiveError("content", "the last frame doesn't match what came before it");
        if (!(await source.atEnd()))
          throw new ArchiveError("altered", "there is something after the last frame");
        yield { kind: "end", ...counts, digest: hash.digest("hex") };
        return;
      } else throw new ArchiveError("content", `${at}: of an unknown kind`);
    }
  } finally {
    key?.fill(0);
    await source.close();
  }
}
