import { createCipheriv, createHash, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { errorSummary } from "@/server/jobs/redact";
import {
  type ArchiveEntry,
  ArchiveError,
  type ArchiveErrorKind,
  type ArchiveHeader,
  type ArchiveTarget,
  MAX_ARCHIVE_BYTES,
  MAX_FRAME_BYTES,
  MAX_VALUE_CHARS,
  openArchive,
  type OpenedEntry,
  sealArchive,
} from "./archive";
import { MOVE_PLAN, type MovedKey, type MoveRule } from "./plan";
import { type Row, travels } from "./transform";

/** fu-B-p601tool step B: the sealed archive, on generated rows. Every refusal goes through `refused`. */
const KEY = Buffer.from("0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0", "hex");
const SHOP = "01900000-0000-7000-8000-0000000000aa";
const OTHER_SHOP = "01900000-0000-7000-8000-0000000000ab";
const USER = "01900000-0000-7000-8000-000000000001";
const UPLOAD = "01900000-0000-7000-8000-0000000000bb";
const NAME = "Zoë O’Brien-Łukasz";
const EMAIL = "zoe.obrien@example.test";
const PHONE = "+447700900123";
const FORGED = "forged-content-marker";
const photoKey = (shop: string, file = "a1b2-1280.webp") =>
  `public/shops/${shop}/${UPLOAD}/${file}`;
const PHOTO = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 255, 10, 13]);

const about: Omit<ArchiveHeader, "format"> = {
  source: { environment: "staging", systemId: "7400000000000000001", databaseOid: "16384" },
  release: "a".repeat(40),
  schema: "5".repeat(64),
  createdAt: "2026-12-23T01:00:00.000Z",
  shops: [{ id: SHOP, suspendedAt: "2026-12-23 00:30:00.123456+00" }],
};
const created = Date.parse(about.createdAt);
const target: ArchiveTarget = {
  environment: "production",
  systemId: "7400000000000000002",
  databaseOid: "16384",
  release: about.release,
  schema: about.schema,
  now: new Date(created + 60_000),
};

/** A row with exactly the columns that travel. */
function row(table: MovedKey, given: Row = {}): Row {
  const rule: MoveRule = MOVE_PLAN[table];
  const columns = Object.keys(rule.columns).filter((c) => {
    const cell = rule.columns[c];
    return cell !== undefined && travels(cell);
  });
  return { ...Object.fromEntries(columns.map((c) => [c, null])), ...given };
}
const user = row("users", { id: USER, name: NAME, email: EMAIL });
const profile = row("customerProfiles", { userId: USER, phoneEnc: PHONE });
const shop = row("shops", { id: SHOP, createdAt: "2026-12-01 09:00:00.000001+00" });
const entries: ArchiveEntry[] = [
  { kind: "rows", table: "users", rows: [user] },
  { kind: "rows", table: "customerProfiles", rows: [profile] },
  { kind: "rows", table: "shops", rows: [shop] },
  { kind: "photo", key: photoKey(SHOP), bytes: PHOTO },
];

async function seal(
  given: { key?: Buffer; about?: Partial<typeof about>; entries?: Iterable<ArchiveEntry> } = {},
) {
  const chunks: Buffer[] = [];
  const summary = await sealArchive(
    given.key ?? KEY,
    { ...about, ...given.about },
    given.entries ?? entries,
    (c) => {
      chunks.push(c);
    },
  );
  return { file: Buffer.concat(chunks), summary };
}

async function* pieces(file: Buffer, size = file.length || 1): AsyncGenerator<Buffer> {
  for (let i = 0; i < file.length; i += size)
    yield await Promise.resolve(file.subarray(i, i + size));
}

type Open = { key?: Buffer; target?: Partial<ArchiveTarget>; size?: number | undefined };
async function open(file: Buffer, o: Open = {}): Promise<OpenedEntry[]> {
  const out: OpenedEntry[] = [];
  for await (const e of openArchive(o.key ?? KEY, pieces(file, o.size), { ...target, ...o.target }))
    out.push(e);
  return out;
}

/** What must never be in an error: values, keys, invented names, and the ids of people. */
const SECRETS = [NAME, "Zoë", EMAIL, PHONE, "7700900123", USER, FORGED].concat(
  KEY.toString("hex"),
  KEY.toString("base64"),
);

/** The kind of a refusal. Also proves, for every refusal in this file, that its text carries no content. */
async function refused(run: Promise<unknown>): Promise<ArchiveErrorKind> {
  const e: unknown = await run.then(
    () => "opened",
    (err: unknown) => err,
  );
  if (!(e instanceof ArchiveError)) throw new Error(`not refused: ${String(e)}`);
  expect(e.cause).toBeUndefined();
  const text = [e.message, e.stack, JSON.stringify(e), errorSummary(e)].join("\n");
  expect(SECRETS.filter((secret) => text.includes(secret))).toEqual([]);
  return e.kind;
}

// ── A second, independent writer of the format (plan §7), so a test can seal what `sealArchive` never would ─────
const PREFIX_BYTES = 8 + 32;
type Forged = { kind: number; content: Buffer | string; last?: boolean };
function forge(frames: Forged[], salt = Buffer.alloc(32, 7)): Buffer {
  const key = Buffer.from(hkdfSync("sha256", KEY, salt, "moz-rewards/shop-move/archive/v1", 32));
  let file = Buffer.concat([Buffer.from("MOZMOVE1"), salt]);
  frames.forEach((f, i) => {
    const plain = Buffer.concat([Buffer.of(f.kind), Buffer.from(f.content)]);
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(i, 8);
    const last = Buffer.of(f.last ? 1 : 0);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.concat([Buffer.from("MOZMOVE1"), nonce, last]));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(plain.length);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    file = Buffer.concat([file, last, length, body, cipher.getAuthTag()]);
  });
  return file;
}
const headerFrame = (given: object = {}): Forged => ({
  kind: 1,
  content: JSON.stringify({ format: 1, ...about, ...given }),
});
const rowsFrame = (table: string, rows: unknown[]): Forged => ({
  kind: 2,
  content: JSON.stringify({ table, rows }),
});
const photoFrame = (key: string, bytes = PHOTO): Forged => ({
  kind: 3,
  content: Buffer.concat([Buffer.of(key.length >> 8, key.length & 255), Buffer.from(key), bytes]),
});
/** The frames, closed by a right trailer with these counts. */
function closed(frames: Forged[], tables: object, photos = 0): Buffer {
  const sha256 = createHash("sha256").update(forge(frames)).digest("hex");
  const content = JSON.stringify({ tables, photos, sha256 });
  return forge([...frames, { kind: 4, content, last: true }]);
}

/** A file cut into its opening and its frames. */
function split(file: Buffer): { opening: Buffer; frames: Buffer[] } {
  const frames: Buffer[] = [];
  for (let at = PREFIX_BYTES; at < file.length;) {
    const end = at + 5 + file.readUInt32BE(at + 1) + 16;
    frames.push(file.subarray(at, end));
    at = end;
  }
  return { opening: file.subarray(0, PREFIX_BYTES), frames };
}
const flip = (file: Buffer, at: number, bit = 1): Buffer => {
  const out = Buffer.from(file);
  out.writeUInt8(out.readUInt8(at) ^ bit, at);
  return out;
};

describe("[P6-01] sealed archive: round trip", () => {
  it.each([1, 7, 64, undefined])("gives back what went in, read in pieces of %s", async (size) => {
    const { file, summary } = await seal();
    const counts = { tables: { users: 1, customerProfiles: 1, shops: 1 }, photos: 1 };
    expect(await open(file, { size })).toEqual([
      { kind: "header", header: { format: 1, ...about } },
      ...entries,
      { kind: "end", ...counts, digest: summary.digest },
    ]);
    expect(summary).toEqual({
      ...counts,
      digest: createHash("sha256").update(file).digest("hex"),
    });
  });

  it("splits many rows over frames and keeps their order", async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row("users", { id: String(i), name: "é".repeat(20_000) }),
    );
    const { file, summary } = await seal({
      entries: [
        { kind: "rows", table: "users", rows },
        { kind: "rows", table: "customerProfiles", rows: [] },
        { kind: "rows", table: "shops", rows: [shop] },
      ],
    });
    expect(split(file).frames.length).toBeGreaterThan(4);
    const read = (await open(file)).flatMap((e) =>
      e.kind === "rows" && e.table === "users" ? e.rows : [],
    );
    expect(read).toEqual(rows);
    expect(summary.tables).toEqual({ users: 60, shops: 1 });
  });

  it("uses a new salt every time, and shows nothing of the content", async () => {
    const [a, b] = [await seal(), await seal()];
    expect(a.summary.digest).not.toBe(b.summary.digest);
    const salt = (f: Buffer) => f.subarray(8, PREFIX_BYTES).toString("hex");
    expect(salt(a.file)).not.toBe(salt(b.file));
    const bodies = split(a.file).frames.map((f) => f.toString("hex"));
    for (const f of split(b.file).frames) expect(bodies).not.toContain(f.toString("hex"));
    for (const text of [...SECRETS, SHOP, "users", "shops"])
      expect(a.file.includes(Buffer.from(text))).toBe(false);
  });

  it("matches the written format: a file made by a second writer opens", async () => {
    const file = closed(
      [headerFrame(), rowsFrame("shops", [shop]), photoFrame(photoKey(SHOP))],
      { shops: 1 },
      1,
    );
    expect((await open(file)).map((e) => e.kind)).toEqual(["header", "rows", "photo", "end"]);
  });
});

describe("[P6-01] sealed archive: tampering", () => {
  it("cut at any byte: refused as cut short, an empty file too", async () => {
    const { file } = await seal();
    for (let n = 0; n < file.length; n++)
      expect(await refused(open(file.subarray(0, n))), `cut at ${String(n)}`).toBe("cut-short");
  }, 60_000);

  it("one flipped bit at any byte: refused", async () => {
    const { file } = await seal();
    for (let at = 0; at < file.length; at++) await refused(open(flip(file, at, 1 << (at % 8))));
  }, 60_000);

  it("a flipped bit in the header, a frame, a tag, the salt or a last flag: altered", async () => {
    const { file } = await seal();
    const { frames } = split(file);
    const [first, second] = [frames[0]?.length ?? 0, frames[1]?.length ?? 0];
    const spots = {
      salt: 8,
      headerFlag: PREFIX_BYTES,
      header: PREFIX_BYTES + 9,
      headerTag: PREFIX_BYTES + first - 1,
      frameFlag: PREFIX_BYTES + first,
      frame: PREFIX_BYTES + first + 9,
      frameTag: PREFIX_BYTES + first + second - 1,
      lastTag: file.length - 1,
    };
    for (const [name, at] of Object.entries(spots))
      expect(await refused(open(flip(file, at))), name).toBe("altered");
  });

  it("a missing, moved or repeated frame: refused, whichever it is", async () => {
    const { file } = await seal();
    const { opening, frames } = split(file);
    const join = (f: Buffer[]) => Buffer.concat([opening, ...f]);
    expect(await open(join(frames))).toHaveLength(6);
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i] ?? opening;
      const without = frames.filter((_, j) => j !== i);
      const isLast = i === frames.length - 1;
      expect(await refused(open(join(without)))).toBe(isLast ? "cut-short" : "altered");
      expect(await refused(open(join([...frames.slice(0, i), frame, ...frames.slice(i)])))).toBe(
        "altered",
      );
      if (!isLast) expect(await refused(open(join([...without, frame])))).toBe("altered");
    }
  });

  it("anything after the last frame: refused", async () => {
    const { file } = await seal();
    expect(await refused(open(Buffer.concat([file, Buffer.of(0)])))).toBe("altered");
    expect(await refused(open(Buffer.concat([file, file])))).toBe("altered");
  });

  it("frames of two archives mixed, even with the same key and content: refused", async () => {
    const [a, b] = [split((await seal()).file), split((await seal()).file)];
    for (let i = 0; i < a.frames.length; i++) {
      const mixed = a.frames.map((f, j) => (j === i ? (b.frames[j] ?? f) : f));
      expect(await refused(open(Buffer.concat([a.opening, ...mixed])))).toBe("altered");
    }
    expect(await refused(open(Buffer.concat([a.opening, ...b.frames])))).toBe("altered");
  });

  it("the wrong key, or a key of the wrong length: refused, on both sides", async () => {
    const { file } = await seal();
    expect(await refused(open(file, { key: flip(KEY, 31) }))).toBe("altered");
    for (const key of [Buffer.alloc(0), KEY.subarray(1), Buffer.concat([KEY, KEY])]) {
      expect(await refused(open(file, { key }))).toBe("key");
      expect(await refused(seal({ key }))).toBe("key");
    }
  });

  it("another file, or a newer format: refused before anything is opened", async () => {
    const { file } = await seal();
    expect(await refused(open(Buffer.from(FORGED.repeat(9))))).toBe("not-an-archive");
    const newer = Buffer.from(file);
    newer.write("2", 7, "latin1");
    expect(await refused(open(newer))).toBe("version");
    const inHeader = headerFrame({ format: 2, [FORGED]: true });
    expect(await refused(open(closed([inHeader], {})))).toBe("version");
  });
});

describe("[P6-01] sealed archive: sizes", () => {
  it("refuses an over-size frame from its length, before reading the frame", async () => {
    const { opening } = split((await seal()).file);
    const head = Buffer.alloc(5);
    head.writeUInt32BE(MAX_FRAME_BYTES + 1, 1);
    let readOn = false;
    async function* input() {
      yield await Promise.resolve(Buffer.concat([opening, head]));
      readOn = true;
      yield Buffer.alloc(1024);
    }
    const run = async () => {
      for await (const e of openArchive(KEY, input(), target)) expect(e).toBeUndefined();
    };
    expect(await refused(run())).toBe("too-large");
    expect(readOn).toBe(false);
  });

  it("refuses an archive over 256 MB, reading and writing", async () => {
    expect(await refused(open(Buffer.alloc(MAX_ARCHIVE_BYTES + 1)))).toBe("too-large");
    const bytes = Buffer.alloc(8 * 1024 * 1024);
    function* many(): Generator<ArchiveEntry> {
      yield { kind: "rows", table: "shops", rows: [shop] };
      for (let i = 0; i < 33; i++)
        yield { kind: "photo", key: photoKey(SHOP, `${String(i)}.webp`), bytes };
    }
    let written = 0;
    const run = sealArchive(KEY, about, many(), (c) => {
      written += c.length;
    });
    expect(await refused(run)).toBe("too-large");
    expect(written).toBeLessThanOrEqual(MAX_ARCHIVE_BYTES);
  }, 60_000);

  it("takes a photo of 8 MB and a value of the longest length, and nothing longer", async () => {
    const photo = (bytes: Buffer): ArchiveEntry[] => [
      { kind: "rows", table: "shops", rows: [shop] },
      { kind: "photo", key: photoKey(SHOP), bytes },
    ];
    const most = Buffer.alloc(8 * 1024 * 1024, 1);
    expect(await open((await seal({ entries: photo(most) })).file)).toHaveLength(4);
    const over = Buffer.concat([most, Buffer.of(1)]);
    expect(await refused(seal({ entries: photo(over) }))).toBe("too-large");
    expect(await refused(seal({ entries: photo(Buffer.alloc(0)) }))).toBe("content");

    const named = (chars: number): ArchiveEntry[] => [
      { kind: "rows", table: "users", rows: [{ ...user, name: "x".repeat(chars) }] },
      { kind: "rows", table: "shops", rows: [shop] },
    ];
    expect(await open((await seal({ entries: named(MAX_VALUE_CHARS) })).file)).toHaveLength(4);
    expect(await refused(seal({ entries: named(MAX_VALUE_CHARS + 1) }))).toBe("content");
  });
});

describe("[P6-01] sealed archive: where and when it may be opened", () => {
  it("opens for 24 hours; later, dated ahead, or without a clock: refused", async () => {
    const { file } = await seal();
    const at = (ms: number) => ({ target: { now: new Date(created + ms) } });
    const day = 24 * 60 * 60 * 1000;
    expect(await open(file, at(day))).toHaveLength(6);
    expect(await refused(open(file, at(day + 1)))).toBe("expired");
    expect(await open(file, at(-5 * 60_000))).toHaveLength(6);
    expect(await refused(open(file, at(-5 * 60_000 - 1)))).toBe("expired");
    expect(await refused(open(file, at(Number.NaN)))).toBe("expired");
  });

  it("refuses the database it came from; another database of that cluster is fine", async () => {
    const { file } = await seal();
    const same = { systemId: about.source.systemId, databaseOid: about.source.databaseOid };
    expect(await refused(open(file, { target: same }))).toBe("same-database");
    expect(await open(file, { target: { ...same, databaseOid: "16385" } })).toHaveLength(6);
  });

  it.each([
    ["staging", "production", true],
    ["local", "test", true],
    ["test", "test", true],
    ["staging", "staging", false],
    ["staging", "local", false],
    ["local", "production", false],
    ["test", "staging", false],
  ] as const)("from %s into %s: %s", async (from, into, allowed) => {
    const { file } = await seal({ about: { source: { ...about.source, environment: from } } });
    const run = open(file, { target: { environment: into } });
    if (allowed) expect(await run).toHaveLength(6);
    else expect(await refused(run)).toBe("environment");
  });

  it("refuses another release or another schema", async () => {
    const { file } = await seal();
    expect(await refused(open(file, { target: { release: "b".repeat(40) } }))).toBe("release");
    expect(await refused(open(file, { target: { schema: "6".repeat(64) } }))).toBe("schema");
  });

  it("a header that is refused gives out nothing", async () => {
    const { file } = await seal();
    const seen: OpenedEntry[] = [];
    const run = async () => {
      const late = { ...target, now: new Date(created + 48 * 3_600_000) };
      for await (const e of openArchive(KEY, pieces(file), late)) seen.push(e);
    };
    expect(await refused(run())).toBe("expired");
    expect(seen).toEqual([]);
  });
});

describe("[P6-01] sealed archive: content that is sealed right but forged", () => {
  const shops = rowsFrame("shops", [shop]);
  const one = { shops: 1 };
  const without = (r: Row, column: string) =>
    Object.fromEntries(Object.entries(r).filter(([c]) => c !== column));

  it.each<[string, Buffer]>([
    ["no rows at all", closed([headerFrame()], {})],
    [
      "a named shop that isn't there",
      closed([headerFrame(), rowsFrame("users", [user])], { users: 1 }),
    ],
    ["an unknown table", closed([headerFrame(), rowsFrame(FORGED, [user]), shops], one)],
    ["a table that never moves", closed([headerFrame(), rowsFrame("sessions", [{}]), shops], one)],
    ["a table written fresh", closed([headerFrame(), rowsFrame("auditLogs", [{}]), shops], one)],
    [
      "an extra column",
      closed([headerFrame(), rowsFrame("shops", [{ ...shop, [FORGED]: "x" }])], one),
    ],
    ["a missing column", closed([headerFrame(), rowsFrame("shops", [without(shop, "id")])], one)],
    [
      "a value that isn't text",
      closed([headerFrame(), rowsFrame("shops", [{ ...shop, name: 1 }])], one),
    ],
    ["a row that isn't an object", closed([headerFrame(), rowsFrame("shops", [FORGED])], one)],
    ["an empty batch", closed([headerFrame(), rowsFrame("users", []), shops], one)],
    [
      "tables out of order",
      closed([headerFrame(), shops, rowsFrame("users", [user])], { ...one, users: 1 }),
    ],
    [
      "rows after photos",
      closed(
        [headerFrame(), shops, photoFrame(photoKey(SHOP)), rowsFrame("uploads", [row("uploads")])],
        { ...one, uploads: 1 },
        1,
      ),
    ],
    ["text that isn't JSON", closed([headerFrame(), { kind: 2, content: PHONE }], one)],
    ["a frame without content", closed([headerFrame(), { kind: 2, content: "" }], one)],
    ["an unknown kind", closed([headerFrame(), { kind: 9, content: FORGED }, shops], one)],
    ["a second header", closed([headerFrame(), headerFrame(), shops], one)],
    ["no header", closed([shops], one)],
    ["a header under another kind", closed([{ ...headerFrame(), kind: 2 }, shops], one)],
    ["wrong counts", closed([headerFrame(), shops], { shops: 2 })],
    ["wrong photo count", closed([headerFrame(), shops], one, 1)],
    ["a last frame that isn't the trailer", forge([headerFrame(), { ...shops, last: true }])],
    [
      "a trailer that isn't the last frame",
      forge([headerFrame(), shops, { kind: 4, content: "{}" }]),
    ],
    [
      "a trailer with another hash",
      forge([
        headerFrame(),
        shops,
        {
          kind: 4,
          last: true,
          content: JSON.stringify({ tables: one, photos: 0, sha256: "0".repeat(64) }),
        },
      ]),
    ],
    [
      "another shop's photo",
      closed([headerFrame(), shops, photoFrame(photoKey(OTHER_SHOP))], one, 1),
    ],
    [
      "a photo path with dots",
      closed([headerFrame(), shops, photoFrame(photoKey(SHOP, "../../x.webp"))], one, 1),
    ],
    [
      "a photo outside public/",
      closed([headerFrame(), shops, photoFrame(`incoming/${SHOP}/${UPLOAD}`)], one, 1),
    ],
    [
      "a photo that is SVG",
      closed([headerFrame(), shops, photoFrame(photoKey(SHOP, "a.svg"))], one, 1),
    ],
    [
      "a photo twice",
      closed(
        [headerFrame(), shops, photoFrame(photoKey(SHOP)), photoFrame(photoKey(SHOP))],
        one,
        1,
      ),
    ],
    [
      "a photo frame cut inside its key",
      closed([headerFrame(), shops, { kind: 3, content: Buffer.of(0, 200, 1) }], one, 1),
    ],
  ])("%s: refused", async (_name, file) => {
    expect(await refused(open(file))).toBe("content");
  });

  it.each<[string, object]>([
    ["an unknown field", { [FORGED]: 1 }],
    ["no shops", { shops: [] }],
    ["a shop twice", { shops: [about.shops[0], about.shops[0]] }],
    ["a shop id that isn't one", { shops: [{ ...about.shops[0], id: FORGED }] }],
    ["a suspension time in another form", { shops: [{ id: SHOP, suspendedAt: FORGED }] }],
    ["a date that isn't one", { createdAt: "2026-13-45T01:00:00.000Z" }],
    ["production as the source", { source: { ...about.source, environment: "production" } }],
    ["no database identity", { source: { environment: "staging" } }],
    ["a fingerprint that isn't one", { schema: FORGED }],
  ])("a header with %s: refused, reading and writing", async (_name, given) => {
    const file = closed([headerFrame(given), shops], one);
    expect(await refused(open(file))).toBe("content");
    expect(await refused(seal({ about: given }))).toBe("content");
  });

  it("the writer refuses the same: a stray column, a wrong order, a missing shop, another's photo", async () => {
    const people: ArchiveEntry = { kind: "rows", table: "users", rows: [user] };
    const mine: ArchiveEntry = { kind: "rows", table: "shops", rows: [shop] };
    const bad: ArchiveEntry[][] = [
      [],
      [people],
      [mine, people],
      [{ kind: "rows", table: "users", rows: [{ ...user, [FORGED]: PHONE }] }, mine],
      [mine, { kind: "photo", key: photoKey(OTHER_SHOP), bytes: PHOTO }],
      [mine, { kind: "photo", key: photoKey(SHOP), bytes: PHOTO }, mine],
    ];
    for (const list of bad) expect(await refused(seal({ entries: list }))).toBe("content");
  });

  it("names the table and the column, so the operator can find it", async () => {
    const long = { ...user, name: NAME.repeat(MAX_VALUE_CHARS) };
    const run = seal({ entries: [{ kind: "rows", table: "users", rows: [long] }] });
    await expect(run).rejects.toThrow("users.name: a row isn't in the planned form");
  });

  it("a failed export leaves a file that never opens to its end", async () => {
    const chunks: Buffer[] = [];
    async function* failing(): AsyncGenerator<ArchiveEntry> {
      yield* entries.slice(0, 3);
      await Promise.reject(new Error("the database went away"));
    }
    const run = sealArchive(KEY, about, failing(), (c) => {
      chunks.push(c);
    });
    await expect(run).rejects.toThrow("the database went away");
    expect(await refused(open(Buffer.concat(chunks)))).toBe("cut-short");
  });
});

describe("[P6-01] sealed archive: the shops' rows are the ones the header names (step C)", () => {
  const other = { ...shop, id: OTHER_SHOP };
  const both = { shops: [about.shops[0]!, { ...about.shops[0]!, id: OTHER_SHOP }] };

  it("the writer refuses another shop's row, and one shop twice", async () => {
    const rows = (...given: Row[]): ArchiveEntry[] => [
      { kind: "rows", table: "shops", rows: given },
    ];
    expect(await refused(seal({ entries: rows(other) }))).toBe("content");
    expect(await refused(seal({ about: both, entries: rows(shop, shop) }))).toBe("content");
    expect((await seal({ about: both, entries: rows(shop, other) })).summary.tables.shops).toBe(2);
  });

  it("the reader refuses the same in a forged archive", async () => {
    const forged = (header: object, ...rows: Row[]) =>
      closed([headerFrame(header), rowsFrame("shops", rows)], { shops: rows.length });
    expect(await refused(open(forged({}, other)))).toBe("content");
    expect(await refused(open(forged(both, shop, shop)))).toBe("content");
  });
});
