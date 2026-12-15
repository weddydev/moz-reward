import { createHash } from "node:crypto";

/**
 * P5-07 step C (SECURITY §12, §15; plan docs/plans/p5-07.md row 8, design check HIGH-1/HIGH-2/MED-6): the audit
 * log's hash chain and the hourly write-once export object. Pure: the worker's export job and `pnpm audit:verify`
 * both build an hour's object from the same rows with these functions, so the bytes (and the object key) are
 * deterministic for a range and the verifier can compare a recomputation byte for byte with the locked copy.
 *
 * One object per UTC hour `[from, to)`: one NDJSON line per audit row in `(at, id)` order, each carrying
 * `hash = sha256(prev ‖ "\n" ‖ canonical row)`, then one manifest line (count, first/last hash, the previous
 * object's last hash as `prev`). The full stored row is hashed and exported, `meta` (scrubbed when written,
 * `recordAudit`) and `ip_hash` included, so an edit of any column breaks the chain.
 */

export const AUDIT_CHAIN_VERSION = 1;
/** The `prev` of the first object of a chain. */
export const GENESIS_HASH = "0".repeat(64);
export const HOUR_MS = 3_600_000;
/** Rows newer than this are never exported (clock skew, statements still running; HIGH-1 adds open transactions). */
export const EXPORT_MARGIN_MS = 5 * 60_000;
/** The export lag alert: the watermark more than 3 hours behind (MED-6). */
export const EXPORT_LAG_ALERT_HOURS = 3;

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOUR_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/;

/** One stored audit row as the export reads it (times and `meta` as Postgres prints them: exact and stable). */
export type AuditExportRow = {
  id: string;
  /** `at` in UTC with microseconds, `YYYY-MM-DDTHH:MM:SS.ffffffZ` (a JS Date would drop the microseconds). */
  at: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string | null;
  /** `meta::text`: Postgres's jsonb output, one line, the same bytes for the same stored value. */
  meta: string;
  ipHash: string | null;
};

export type AuditManifest = {
  t: "manifest";
  v: number;
  chain: string;
  seq: number;
  from: string;
  to: string;
  count: number;
  prev: string;
  first: string | null;
  last: string;
};

export type AuditObject = { key: string; body: Buffer; sha256: string; manifest: AuditManifest };

const J = JSON.stringify;

export const sha256Hex = (data: string | Buffer): string =>
  createHash("sha256").update(data).digest("hex");

/** The row as hashed: fixed key order, `meta` spliced in as stored (already JSON). */
export function canonicalAuditRow(r: AuditExportRow): string {
  if (/[\r\n]/.test(r.meta)) throw new Error("audit export: meta text spans lines");
  return (
    `{"t":"row","id":${J(r.id)},"at":${J(r.at)},"actor_id":${J(r.actorId)},` +
    `"actor_role":${J(r.actorRole)},"action":${J(r.action)},"entity":${J(r.entity)},` +
    `"entity_id":${J(r.entityId)},"meta":${r.meta},"ip_hash":${J(r.ipHash)}}`
  );
}

export const chainHash = (prev: string, canonical: string): string =>
  sha256Hex(`${prev}\n${canonical}`);

export function floorHour(d: Date): Date {
  return new Date(Math.floor(d.getTime() / HOUR_MS) * HOUR_MS);
}

/** `2026-12-14T09:00:00Z` (whole hours only). */
export function isoHour(d: Date): string {
  if (d.getTime() % HOUR_MS !== 0) throw new Error("audit export: not a whole hour");
  return `${d.toISOString().slice(0, 13)}:00:00Z`;
}

/** `audit/<chain>/YYYY/MM/DD/HH.ndjson` for the hour starting at `from` (UTC): one key per hour of a chain. */
export function auditObjectKey(chain: string, from: Date): string {
  if (!UUID.test(chain)) throw new Error("audit export: bad chain id");
  const s = isoHour(from);
  return `audit/${chain}/${s.slice(0, 4)}/${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(11, 13)}.ndjson`;
}

/** The prefix every object of a chain sits under (lexical order of keys = time order). */
export const auditChainPrefix = (chain: string): string => `audit/${chain}/`;

/** One hour's object: rows (already in `(at, id)` order), then the manifest. Same input → same bytes. */
export function buildAuditObject(input: {
  chain: string;
  seq: number;
  from: Date;
  prev: string;
  rows: readonly AuditExportRow[];
}): AuditObject {
  if (!HEX64.test(input.prev)) throw new Error("audit export: bad prev hash");
  const to = new Date(input.from.getTime() + HOUR_MS);
  const lines: string[] = [];
  let hash = input.prev;
  let first: string | null = null;
  for (const row of input.rows) {
    const canonical = canonicalAuditRow(row);
    hash = chainHash(hash, canonical);
    first ??= hash;
    lines.push(`${canonical.slice(0, -1)},"hash":"${hash}"}`);
  }
  const manifest: AuditManifest = {
    t: "manifest",
    v: AUDIT_CHAIN_VERSION,
    chain: input.chain,
    seq: input.seq,
    from: isoHour(input.from),
    to: isoHour(to),
    count: input.rows.length,
    prev: input.prev,
    first,
    last: hash,
  };
  lines.push(J(manifest));
  const body = Buffer.from(`${lines.join("\n")}\n`, "utf8");
  return { key: auditObjectKey(input.chain, input.from), body, sha256: sha256Hex(body), manifest };
}

/** The manifest (last line) of a stored object, or null when it is missing or malformed. */
export function parseAuditManifest(body: Buffer): AuditManifest | null {
  const text = body.toString("utf8");
  const lines = text.split("\n").filter((l) => l.length > 0);
  const last = lines.at(-1);
  if (!last) return null;
  let m: unknown;
  try {
    m = JSON.parse(last);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  const str = (k: string): boolean => typeof o[k] === "string";
  const ok =
    o.t === "manifest" &&
    o.v === AUDIT_CHAIN_VERSION &&
    str("chain") &&
    UUID.test(o.chain as string) &&
    Number.isInteger(o.seq) &&
    (o.seq as number) >= 1 &&
    str("from") &&
    HOUR_ISO.test(o.from as string) &&
    str("to") &&
    HOUR_ISO.test(o.to as string) &&
    Number.isInteger(o.count) &&
    (o.count as number) >= 0 &&
    lines.length === (o.count as number) + 1 &&
    str("prev") &&
    HEX64.test(o.prev as string) &&
    (o.first === null || (str("first") && HEX64.test(o.first as string))) &&
    str("last") &&
    HEX64.test(o.last as string);
  return ok ? (o as unknown as AuditManifest) : null;
}

/**
 * The end (exclusive, a whole hour) up to which rows may be exported now (HIGH-1): never past `now − 5 min`, and
 * never past the start of the oldest transaction still open in the database, whose rows (stamped with their
 * transaction's start by `DEFAULT now()`) may still commit below that point.
 */
export function exportableEnd(input: { now: Date; oldestOpenXact: Date | null }): Date {
  let upper = input.now.getTime() - EXPORT_MARGIN_MS;
  if (input.oldestOpenXact) upper = Math.min(upper, input.oldestOpenXact.getTime());
  return floorHour(new Date(upper));
}

/** Whole hours the export is behind `now` (from the watermark, or the oldest unexported row). */
export function exportLagHours(now: Date, watermark: Date): number {
  return Math.max(0, Math.floor((now.getTime() - watermark.getTime()) / HOUR_MS));
}
