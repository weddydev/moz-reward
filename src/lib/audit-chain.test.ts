import { describe, expect, it } from "vitest";
import {
  auditObjectKey,
  type AuditExportRow,
  buildAuditObject,
  canonicalAuditRow,
  chainHash,
  exportableEnd,
  exportLagHours,
  GENESIS_HASH,
  isoHour,
  parseAuditManifest,
  sha256Hex,
} from "./audit-chain";

const CHAIN = "0193f6a0-0000-7000-8000-000000000001";
const FROM = new Date("2026-12-14T09:00:00Z");

const row = (over: Partial<AuditExportRow> = {}): AuditExportRow => ({
  id: "0193f6a0-1111-7000-8000-000000000001",
  at: "2026-12-14T09:12:03.123456Z",
  actorId: null,
  actorRole: "system",
  action: "system.sweep",
  entity: "retention",
  entityId: null,
  meta: '{"n": 3, "job": "retention"}',
  ipHash: "ab12",
  ...over,
});

describe("[P5-07] audit hash chain: canonical rows and hashes", () => {
  it("hashes the full stored row: any column edit changes the hash", () => {
    const base = chainHash(GENESIS_HASH, canonicalAuditRow(row()));
    const edits: Partial<AuditExportRow>[] = [
      { id: "0193f6a0-1111-7000-8000-000000000002" },
      { at: "2026-12-14T09:12:03.123457Z" },
      { actorId: "0193f6a0-2222-7000-8000-000000000001" },
      { actorRole: "admin" },
      { action: "system.other" },
      { entity: "other" },
      { entityId: "x" },
      { meta: '{"n": 4, "job": "retention"}' },
      { ipHash: "ab13" },
    ];
    for (const e of edits)
      expect(chainHash(GENESIS_HASH, canonicalAuditRow(row(e))), JSON.stringify(e)).not.toBe(base);
  });

  it("chains on the previous hash", () => {
    const c = canonicalAuditRow(row());
    expect(chainHash(GENESIS_HASH, c)).not.toBe(chainHash("1".repeat(64), c));
    expect(chainHash(GENESIS_HASH, c)).toBe(sha256Hex(`${GENESIS_HASH}\n${c}`));
  });

  it("refuses meta text that spans lines (NDJSON)", () => {
    expect(() => canonicalAuditRow(row({ meta: '{"a":\n1}' }))).toThrow(/spans lines/);
  });
});

describe("[P5-07] audit export object: deterministic bytes, key and manifest", () => {
  it("builds the same bytes and key for the same rows (idempotent retry, MED-6)", () => {
    const a = buildAuditObject({
      chain: CHAIN,
      seq: 3,
      from: FROM,
      prev: GENESIS_HASH,
      rows: [row()],
    });
    const b = buildAuditObject({
      chain: CHAIN,
      seq: 3,
      from: FROM,
      prev: GENESIS_HASH,
      rows: [row()],
    });
    expect(a.body.equals(b.body)).toBe(true);
    expect(a.sha256).toBe(b.sha256);
    expect(a.key).toBe(`audit/${CHAIN}/2026/12/14/09.ndjson`);
  });

  it("writes one line per row with its hash, then the manifest", () => {
    const rows = [
      row(),
      row({ id: "0193f6a0-1111-7000-8000-000000000009", at: "2026-12-14T09:40:00.000001Z" }),
    ];
    const o = buildAuditObject({ chain: CHAIN, seq: 1, from: FROM, prev: GENESIS_HASH, rows });
    const lines = o.body.toString("utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    const h1 = chainHash(GENESIS_HASH, canonicalAuditRow(rows[0] ?? row()));
    const h2 = chainHash(h1, canonicalAuditRow(rows[1] ?? row()));
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      t: "row",
      hash: h1,
      meta: { n: 3, job: "retention" },
    });
    expect(JSON.parse(lines[1] ?? "")).toMatchObject({ hash: h2, ip_hash: "ab12" });
    expect(o.manifest).toEqual({
      t: "manifest",
      v: 1,
      chain: CHAIN,
      seq: 1,
      from: "2026-12-14T09:00:00Z",
      to: "2026-12-14T10:00:00Z",
      count: 2,
      prev: GENESIS_HASH,
      first: h1,
      last: h2,
    });
    expect(parseAuditManifest(o.body)).toEqual(o.manifest);
  });

  it("an empty hour still has an object: count 0, last = prev (the watermark advances)", () => {
    const prev = "a".repeat(64);
    const o = buildAuditObject({ chain: CHAIN, seq: 2, from: FROM, prev, rows: [] });
    expect(o.manifest).toMatchObject({ count: 0, first: null, last: prev, prev });
    expect(parseAuditManifest(o.body)).toEqual(o.manifest);
  });

  it("rejects a malformed or truncated object's manifest", () => {
    const o = buildAuditObject({
      chain: CHAIN,
      seq: 1,
      from: FROM,
      prev: GENESIS_HASH,
      rows: [row()],
    });
    const text = o.body.toString("utf8");
    expect(parseAuditManifest(Buffer.from(""))).toBeNull();
    expect(parseAuditManifest(Buffer.from("not json\n"))).toBeNull();
    // A row line removed: the count no longer matches the lines.
    expect(parseAuditManifest(Buffer.from(text.split("\n").slice(1).join("\n")))).toBeNull();
    expect(parseAuditManifest(Buffer.from(text.replace('"v":1', '"v":2')))).toBeNull();
  });

  it("keys and hours are whole UTC hours only", () => {
    expect(isoHour(new Date("2026-03-29T01:00:00Z"))).toBe("2026-03-29T01:00:00Z");
    expect(() => isoHour(new Date("2026-03-29T01:00:01Z"))).toThrow();
    expect(() => auditObjectKey("not-a-uuid", FROM)).toThrow();
  });
});

describe("[P5-07] export bound: 5 minutes back and never past an open transaction (HIGH-1)", () => {
  const now = new Date("2026-12-14T10:07:00Z");
  it("is the last whole hour at least 5 minutes old", () => {
    expect(exportableEnd({ now, oldestOpenXact: null }).toISOString()).toBe(
      "2026-12-14T10:00:00.000Z",
    );
    expect(
      exportableEnd({ now: new Date("2026-12-14T10:04:59Z"), oldestOpenXact: null }).toISOString(),
    ).toBe("2026-12-14T09:00:00.000Z");
  });

  it("stops before the hour of the oldest open transaction", () => {
    expect(
      exportableEnd({ now, oldestOpenXact: new Date("2026-12-14T09:58:00Z") }).toISOString(),
    ).toBe("2026-12-14T09:00:00.000Z");
    // A transaction that started exactly on the hour: its rows (at ≥ 10:00) sit in the next hour.
    expect(
      exportableEnd({ now, oldestOpenXact: new Date("2026-12-14T10:00:00Z") }).toISOString(),
    ).toBe("2026-12-14T10:00:00.000Z");
  });

  it("measures the lag in whole hours", () => {
    expect(exportLagHours(now, new Date("2026-12-14T07:00:00Z"))).toBe(3);
    expect(exportLagHours(now, new Date("2026-12-14T11:00:00Z"))).toBe(0);
  });
});
