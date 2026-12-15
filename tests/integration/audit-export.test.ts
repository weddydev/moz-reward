import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditAction } from "@/lib/audit-catalog";
import {
  auditChainPrefix,
  auditObjectKey,
  buildAuditObject,
  floorHour,
  HOUR_MS,
  parseAuditManifest,
  sha256Hex,
} from "@/lib/audit-chain";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditBucket, LOCAL_AUDIT_BUCKET } from "@/server/integrations/storage/audit-bucket";
import { allBatches, auditRowsForVerify } from "@/server/repos/audit-export";
import { opsAlert, securityAlert } from "@/server/security/alert";
import { auditAs } from "@/server/services/audit";
import { runAuditExport, verifyAuditExport } from "@/server/services/audit-export-job";
import { runRetention } from "@/server/services/retention-job";

vi.mock("@/server/security/alert", () => ({ securityAlert: vi.fn(), opsAlert: vi.fn() }));

/**
 * P5-07 step C (SECURITY §12, §15; plan docs/plans/p5-07.md rows 8–9; design check HIGH-1, HIGH-2, MED-6, MED-7;
 * CARRIED C-300; drizzle/0141): the audit log goes hourly to the write-once bucket (MinIO with object lock here) as a
 * hash chain; the daily verify rebuilds each hour from the database and compares it with the locked object; the
 * 2-year retention drop waits for the export and refuses a month whose rows don't match what was exported.
 */
const SCOPE = systemScope("test: audit export");
const MIN = 60_000;
const APPEND_ONLY = "23001"; // restrict_violation, raised by reject_mutation()
const CHECK = "23514";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

/** Test-made partitions (`audit_logs_t…`), dropped after the file. */
const madeParts: string[] = [];

/** Makes sure a partition covers the whole UTC month of `at` (the migrations make this month and the ones ahead). */
async function coverMonth(at: Date): Promise<void> {
  const lower = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const upper = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  const [hit] = await db().execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.audit_logs'::regclass
       AND pg_get_expr(c.relpartbound, c.oid) LIKE ${`FOR VALUES FROM ('${lower.toISOString().slice(0, 10)}%`}`);
  if ((hit?.n ?? 0) > 0) return;
  const name = `audit_logs_t${lower.toISOString().slice(0, 7).replace("-", "")}`;
  await db().execute(sql`
    CREATE TABLE ${sql.identifier(name)} PARTITION OF audit_logs
      FOR VALUES FROM (${sql.raw(`'${lower.toISOString()}'`)}) TO (${sql.raw(`'${upper.toISOString()}'`)})`);
  await db().execute(sql`ALTER TABLE ${sql.identifier(name)} OWNER TO moz_partitions`);
  madeParts.push(name);
}

/** Empties the audit log and the batch table (both append-only: the owner, past the triggers). */
async function reset(): Promise<void> {
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`TRUNCATE audit_export_batches, audit_logs`);
  });
}

/** One audit row at `at`, written as the owner (fixtures only; the app writes through recordAudit). */
async function row(at: Date, meta: Record<string, unknown> = { n: 1 }): Promise<string> {
  const id = newId();
  await db().execute(sql`
    INSERT INTO audit_logs (id, actor_role, action, entity, at, meta)
    VALUES (${id}::uuid, 'system', 'test.export', 'test', ${at.toISOString()}::timestamptz,
            ${JSON.stringify(meta)}::jsonb)`);
  return id;
}

/** Runs `fn` as the owner past the append-only triggers (the tampering a verify must catch). */
async function tamper(fn: (q: ReturnType<typeof db>) => Promise<unknown>): Promise<void> {
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await fn(tx as unknown as ReturnType<typeof db>);
  });
}

/** `[n] [count]` per batch, in seq order. */
async function batchCounts(): Promise<number[]> {
  return (await allBatches(SCOPE)).map((b) => b.rowCount);
}

/** The root client on the local audit bucket (MinIO), for what the worker's interface can't even ask. */
function rootClient(): S3Client {
  return new S3Client({
    endpoint: process.env.S3_ENDPOINT ?? "http://127.0.0.1:9000",
    region: process.env.S3_REGION ?? "auto",
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
    },
  });
}

/** A whole hour in a past month this file owns: the 10th, 10:00 UTC, three months back. */
function baseHour(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 10, 10));
}
const at = (base: Date, ms: number): Date => new Date(base.getTime() + ms);

beforeAll(async () => {
  await coverMonth(baseHour());
});

beforeEach(async () => {
  await reset();
  vi.mocked(securityAlert).mockClear();
  vi.mocked(opsAlert).mockClear();
});

afterAll(async () => {
  await reset();
  for (const p of madeParts.reverse())
    await db().execute(sql`DROP TABLE IF EXISTS ${sql.identifier(p)}`);
});

describe("[P5-07] hourly audit export to the write-once bucket (step C)", () => {
  it("exports every whole hour once, empty hours included, and a rerun adds nothing", async () => {
    const B = baseHour();
    const a = await row(at(B, 10 * MIN));
    const b = await row(at(B, 20 * MIN));
    const c = await row(at(B, 2 * HOUR_MS + 5 * MIN));
    // The clock 5 min past the end of hour 3: three hours are over (the 5 min margin), hour 4 isn't.
    const asOf = at(B, 3 * HOUR_MS + 5 * MIN);

    const first = await runAuditExport(SCOPE, { asOf });
    expect(first).toMatchObject({ hours: 3, rows: 3, skipped: false, notConfigured: false });
    expect(first.watermark?.toISOString()).toBe(at(B, 3 * HOUR_MS).toISOString());
    expect(await batchCounts()).toEqual([2, 0, 1]);

    const batches = await allBatches(SCOPE);
    const chain = batches[0]?.chainId ?? "";
    const keys = await auditBucket.listAll(auditChainPrefix(chain));
    expect(keys).toEqual([0, 1, 2].map((h) => auditObjectKey(chain, at(B, h * HOUR_MS))));
    // Each object: its rows in order, each hash continuing the last, then a manifest naming the previous hour.
    let prev = "0".repeat(64);
    for (const [i, key] of keys.entries()) {
      const body = await auditBucket.get(key);
      if (!body) throw new Error(`missing ${key}`);
      const manifest = parseAuditManifest(body);
      expect(manifest).toMatchObject({ seq: i + 1, prev, count: [2, 0, 1][i] });
      expect(batches[i]).toMatchObject({ objectKey: key, objectSha256: sha256Hex(body) });
      prev = manifest?.last ?? "";
    }
    const firstBody = (await auditBucket.get(keys[0] ?? ""))?.toString("utf8") ?? "";
    expect(firstBody.indexOf(a)).toBeGreaterThan(-1);
    expect(firstBody.indexOf(a)).toBeLessThan(firstBody.indexOf(b));
    expect((await auditBucket.get(keys[2] ?? ""))?.toString("utf8")).toContain(c);

    // Same clock again: nothing new, nothing rewritten.
    expect(await runAuditExport(SCOPE, { asOf })).toMatchObject({ hours: 0, rows: 0 });
    expect(await batchCounts()).toEqual([2, 0, 1]);

    const verified = await verifyAuditExport(SCOPE, { now: asOf });
    expect(verified).toMatchObject({ ok: true, checked: 3, objects: 3, problems: [] });
    expect(securityAlert).not.toHaveBeenCalled();
  });

  it("starts nothing with no audit row, and alerts when the export is more than 3 hours behind", async () => {
    expect(await runAuditExport(SCOPE)).toMatchObject({ hours: 0, watermark: null, lagHours: 0 });
    expect(opsAlert).not.toHaveBeenCalled();

    const B = baseHour();
    await row(at(B, 10 * MIN));
    // A run limited to one hour while 6 are over: 5 hours behind → the lag alert (MED-6).
    const r = await runAuditExport(SCOPE, { asOf: at(B, 6 * HOUR_MS + 5 * MIN), maxHours: 1 });
    expect(r).toMatchObject({ hours: 1, lagHours: 5 });
    expect(opsAlert).toHaveBeenCalledWith("audit.export_lag", { hoursBehind: 5 });
  });

  it("never exports an hour a still-open transaction may write into (HIGH-1)", async () => {
    const now0 = new Date();
    await coverMonth(at(now0, -HOUR_MS));
    await row(at(floorHour(now0), -50 * MIN));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let opened!: () => void;
    const isOpen = new Promise<void>((resolve) => (opened = resolve));
    const lateId = newId();
    let lateAt = now0;
    // A writer whose transaction began now: its row is stamped with that start (DEFAULT now()) and commits later.
    const writer = db().transaction(async (tx) => {
      const [r] = await tx.execute<{ at: Date | string }>(sql`
        INSERT INTO audit_logs (id, actor_role, action, entity) VALUES (${lateId}::uuid, 'system', 'test.late', 'test')
        RETURNING at`);
      lateAt = new Date(r?.at ?? now0);
      opened();
      await held;
    });
    await isOpen;
    try {
      // The clock alone would allow two more hours; the open transaction holds the export at its start's hour.
      const hourOf = floorHour(lateAt);
      const asOf = at(hourOf, 2 * HOUR_MS + 6 * MIN);
      const during = await runAuditExport(SCOPE, { asOf });
      expect(during.hours).toBeGreaterThanOrEqual(1);
      expect(during.watermark?.toISOString()).toBe(hourOf.toISOString());
      release();
      await writer;

      await runAuditExport(SCOPE, { asOf });
      const batches = await allBatches(SCOPE);
      const hour = batches.find((b) => b.fromAt.getTime() === hourOf.getTime());
      expect(hour?.rowCount).toBe(1);
      expect((await auditBucket.get(hour?.objectKey ?? ""))?.toString("utf8")).toContain(lateId);
      expect(await verifyAuditExport(SCOPE, { now: asOf })).toMatchObject({ ok: true });
    } finally {
      release();
      await writer.catch(() => {});
    }
  });

  it("skips a run while another export holds the lock (MED-6)", async () => {
    const B = baseHour();
    await row(at(B, 10 * MIN));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const other = db().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('moz:audit-export', 0))`);
      locked();
      await held;
    });
    await isLocked;
    try {
      const r = await runAuditExport(SCOPE, { asOf: at(B, HOUR_MS + 5 * MIN) });
      expect(r).toMatchObject({ skipped: true, hours: 0 });
      expect(await batchCounts()).toEqual([]);
    } finally {
      release();
      await other;
    }
    expect(await runAuditExport(SCOPE, { asOf: at(B, HOUR_MS + 5 * MIN) })).toMatchObject({
      hours: 1,
    });
  });

  it("records an hour whose object a crashed run already wrote, and stops with a critical alert when it differs", async () => {
    const B = baseHour();
    await row(at(B, 10 * MIN));
    await row(at(B, HOUR_MS + 10 * MIN));
    await row(at(B, 2 * HOUR_MS + 10 * MIN));
    await runAuditExport(SCOPE, { asOf: at(B, HOUR_MS + 5 * MIN) });
    const [one] = await allBatches(SCOPE);
    if (!one) throw new Error("no first batch");

    // Hour 2: a run wrote the object and died before recording its batch. The rerun finds the same bytes (412).
    const from2 = at(B, HOUR_MS);
    const same = buildAuditObject({
      chain: one.chainId,
      seq: 2,
      from: from2,
      prev: one.lastHash,
      rows: await auditRowsForVerify(SCOPE, from2, at(from2, HOUR_MS)),
    });
    expect(await auditBucket.putIfAbsent(same.key, same.body)).toBe("created");
    const r2 = await runAuditExport(SCOPE, { asOf: at(B, 2 * HOUR_MS + 5 * MIN) });
    expect(r2).toMatchObject({ hours: 1, rows: 1 });
    expect(securityAlert).not.toHaveBeenCalled();

    // Hour 3: something else sits at its key (here: the hour without its row). Nothing is recorded; critical alert.
    const [, two] = await allBatches(SCOPE);
    const from3 = at(B, 2 * HOUR_MS);
    const other = buildAuditObject({
      chain: one.chainId,
      seq: 3,
      from: from3,
      prev: two?.lastHash ?? "",
      rows: [],
    });
    expect(await auditBucket.putIfAbsent(other.key, other.body)).toBe("created");
    await expect(runAuditExport(SCOPE, { asOf: at(B, 3 * HOUR_MS + 5 * MIN) })).rejects.toThrow(
      /exists with other content/,
    );
    expect(await batchCounts()).toEqual([1, 1]);
    expect(securityAlert).toHaveBeenCalledWith(
      "audit.integrity",
      expect.objectContaining({ check: "export_object_differs", key: other.key, seq: 3 }),
      { urgent: true },
    );
  });

  it("keeps an exported object: no version deleted, an overwrite only adds a version the verify catches (MED-7)", async () => {
    const B = baseHour();
    await row(at(B, 10 * MIN));
    const asOf = at(B, HOUR_MS + 5 * MIN);
    await runAuditExport(SCOPE, { asOf });
    const [one] = await allBatches(SCOPE);
    const key = one?.objectKey ?? "";
    const original = await auditBucket.get(key);

    const s3 = rootClient();
    try {
      // The worker's own interface refuses to write over it.
      expect(await auditBucket.putIfAbsent(key, Buffer.from("x\n"))).toBe("exists");
      const versions = await s3.send(
        new ListObjectVersionsCommand({ Bucket: LOCAL_AUDIT_BUCKET, Prefix: key }),
      );
      const versionId = versions.Versions?.[0]?.VersionId;
      expect(versionId).toBeTruthy();
      // Object lock (COMPLIANCE mode): not even the root user removes the locked version.
      await expect(
        s3.send(
          new DeleteObjectCommand({ Bucket: LOCAL_AUDIT_BUCKET, Key: key, VersionId: versionId }),
        ),
      ).rejects.toThrow();
      // A plain overwrite (no condition) lands as a new version over the locked one…
      await s3.send(
        new PutObjectCommand({ Bucket: LOCAL_AUDIT_BUCKET, Key: key, Body: Buffer.from("x\n") }),
      );
      // …which the verify reports, while the original version stays readable.
      const v = await verifyAuditExport(SCOPE, { now: asOf });
      expect(v.ok).toBe(false);
      expect(v.problems.map((p) => p.check)).toContain("object_unreadable");
      const after = await s3.send(
        new ListObjectVersionsCommand({ Bucket: LOCAL_AUDIT_BUCKET, Prefix: key }),
      );
      expect(after.Versions?.map((x) => x.VersionId)).toContain(versionId);
      expect(original && sha256Hex(original)).toBe(one?.objectSha256);
    } finally {
      s3.destroy();
    }
  });

  it("exports the scrubbed meta only: no email or phone number reaches the bucket (Q1)", async () => {
    await auditAs(SCOPE, {
      action: "test.export_pii" as AuditAction,
      entity: "test",
      meta: { note: "write to jane.doe@example.com or call 07700 900123" },
    });
    const asOf = new Date(Date.now() + 2 * HOUR_MS);
    const r = await runAuditExport(SCOPE, { asOf });
    expect(r.rows).toBe(1);
    const [b] = (await allBatches(SCOPE)).filter((x) => x.rowCount > 0);
    const body = (await auditBucket.get(b?.objectKey ?? ""))?.toString("utf8") ?? "";
    expect(body).toContain("test.export_pii");
    expect(body).not.toContain("jane.doe@example.com");
    expect(body).not.toContain("07700 900123");
  });
});

describe("[P5-07] the batch table is append-only and contiguous (step C)", () => {
  it("refuses an update, a delete, a truncate, a gap and a second chain", async () => {
    const B = baseHour();
    await row(at(B, 10 * MIN));
    await runAuditExport(SCOPE, { asOf: at(B, HOUR_MS + 5 * MIN) });
    const [one] = await allBatches(SCOPE);
    if (!one) throw new Error("no batch");
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE audit_export_batches SET row_count = 9 WHERE seq = 1`),
      ),
    ).toBe(APPEND_ONLY);
    expect(await pgCode(() => db().execute(sql`DELETE FROM audit_export_batches`))).toBe(
      APPEND_ONLY,
    );
    expect(await pgCode(() => db().execute(sql`TRUNCATE audit_export_batches`))).toBe(APPEND_ONLY);
    const insert = (seq: number, from: Date, prev: string, chain = one.chainId) =>
      db().execute(sql`
        INSERT INTO audit_export_batches
          (seq, chain_id, from_at, to_at, row_count, prev_hash, last_hash, object_key, object_sha256)
        VALUES (${seq}, ${chain}::uuid, ${from.toISOString()}::timestamptz,
                ${at(from, HOUR_MS).toISOString()}::timestamptz, 0, ${prev}, ${prev},
                ${`k-${newId()}`}, ${"a".repeat(64)})`);
    // A gap (next hour skipped), a wrong prev, another chain: all refused.
    expect(await pgCode(() => insert(2, at(B, 2 * HOUR_MS), one.lastHash))).toBe(CHECK);
    expect(await pgCode(() => insert(2, at(B, HOUR_MS), "b".repeat(64)))).toBe(CHECK);
    expect(await pgCode(() => insert(2, at(B, HOUR_MS), one.lastHash, newId()))).toBe(CHECK);
    // The app roles can't touch it at all; the worker only reads and appends.
    const grants = await db().execute<{ role: string; p: string }>(sql`
      SELECT grantee AS role, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
        FROM information_schema.role_table_grants
       WHERE table_name = 'audit_export_batches' AND grantee LIKE 'moz\\_%'
       GROUP BY grantee ORDER BY grantee`);
    expect([...grants]).toEqual([
      { role: "moz_partitions", p: "SELECT" },
      { role: "moz_worker", p: "INSERT,SELECT" },
    ]);
  });
});

describe("[P5-07] verify catches what was changed after the export (HIGH-2)", () => {
  async function exported(): Promise<{ asOf: Date; ids: string[] }> {
    const B = baseHour();
    const ids = [await row(at(B, 10 * MIN)), await row(at(B, HOUR_MS + 10 * MIN))];
    const asOf = at(B, 2 * HOUR_MS + 5 * MIN);
    await runAuditExport(SCOPE, { asOf });
    expect((await verifyAuditExport(SCOPE, { now: asOf })).ok).toBe(true);
    return { asOf, ids };
  }

  function expectCritical(): void {
    expect(securityAlert).toHaveBeenCalledWith(
      "audit.integrity",
      expect.objectContaining({ check: "verify" }),
      { urgent: true },
    );
  }

  it("an edited row", async () => {
    const { asOf, ids } = await exported();
    await tamper((q) =>
      q.execute(sql`UPDATE audit_logs SET meta = '{"n":2}'::jsonb WHERE id = ${ids[0]}::uuid`),
    );
    const v = await verifyAuditExport(SCOPE, { now: asOf });
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual([expect.objectContaining({ check: "content_mismatch", seq: 1 })]);
    expectCritical();
  });

  it("a deleted row", async () => {
    const { asOf, ids } = await exported();
    await tamper((q) => q.execute(sql`DELETE FROM audit_logs WHERE id = ${ids[1]}::uuid`));
    const v = await verifyAuditExport(SCOPE, { now: asOf });
    expect(v.problems).toEqual([expect.objectContaining({ check: "content_mismatch", seq: 2 })]);
    expectCritical();
  });

  it("an edited row together with its batch row (the bucket is the proof, not the table)", async () => {
    const { asOf, ids } = await exported();
    await tamper((q) =>
      q.execute(sql`UPDATE audit_logs SET action = 'test.edited' WHERE id = ${ids[0]}::uuid`),
    );
    const rows = await auditRowsForVerify(SCOPE, baseHour(), at(baseHour(), HOUR_MS));
    const [one] = await allBatches(SCOPE);
    const forged = buildAuditObject({
      chain: one?.chainId ?? "",
      seq: 1,
      from: baseHour(),
      prev: "0".repeat(64),
      rows,
    });
    await tamper((q) =>
      q.execute(sql`
        UPDATE audit_export_batches SET last_hash = ${forged.manifest.last}, object_sha256 = ${forged.sha256}
         WHERE seq = 1`),
    );
    const v = await verifyAuditExport(SCOPE, { now: asOf });
    expect(v.ok).toBe(false);
    expect(v.problems.map((p) => p.check)).toContain("content_mismatch");
    expectCritical();
  });

  it("a row back-dated before the chain's first hour", async () => {
    const { asOf } = await exported();
    await row(at(baseHour(), -2 * HOUR_MS));
    const v = await verifyAuditExport(SCOPE, { now: asOf });
    expect(v.problems.map((p) => p.check)).toEqual(["rows_before_chain"]);
  });
});

describe("[P5-07] C-300: the 2-year drop waits for the export and the counts", () => {
  it("refuses before the watermark, refuses and alerts on a count mismatch, drops at exactly the upper bound, and the chain still verifies", async () => {
    // The month just past the 2-year floor (the one the retention drop takes next).
    const now = new Date();
    const upper = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 24, 1));
    const lower = new Date(Date.UTC(upper.getUTCFullYear(), upper.getUTCMonth() - 1, 1));
    await coverMonth(lower);
    const name = `audit_logs_t${lower.toISOString().slice(0, 7).replace("-", "")}`;
    const exists = async (): Promise<boolean> => {
      const [r] = await db().execute<{ ok: boolean }>(
        sql`SELECT to_regclass(${`public.${name}`}) IS NOT NULL AS ok`,
      );
      return r?.ok ?? false;
    };
    expect(await exists()).toBe(true);
    await row(at(upper, -2 * HOUR_MS + 10 * MIN));
    await row(at(upper, -HOUR_MS + 10 * MIN));

    // Exported up to an hour before the month's end: not yet.
    await runAuditExport(SCOPE, { asOf: at(upper, -HOUR_MS + 5 * MIN) });
    let r = await runRetention(SCOPE);
    expect(r).toMatchObject({ auditMonths: 0, auditMonthsRefused: 1 });
    expect(opsAlert).toHaveBeenCalledWith(
      "audit.drop_refused",
      expect.objectContaining({ reason: "not_exported", rows: 2, exported: 1 }),
    );
    expect(await exists()).toBe(true);

    // A late row lands in the already-exported hour; the export reaches the month's end: counts differ.
    const late = await row(at(upper, -2 * HOUR_MS + 30 * MIN));
    await runAuditExport(SCOPE, { asOf: at(upper, 5 * MIN) });
    expect((await allBatches(SCOPE)).at(-1)?.toAt.toISOString()).toBe(upper.toISOString());
    vi.mocked(opsAlert).mockClear();
    r = await runRetention(SCOPE);
    expect(r).toMatchObject({ auditMonths: 0, auditMonthsRefused: 1 });
    expect(opsAlert).toHaveBeenCalledWith(
      "audit.drop_refused",
      expect.objectContaining({ reason: "count_mismatch", rows: 3, exported: 2 }),
    );
    expect(securityAlert).toHaveBeenCalledWith(
      "audit.integrity",
      expect.objectContaining({ check: "month_count", rows: 3, exported: 2 }),
      { urgent: true },
    );
    expect(await exists()).toBe(true);

    // Counts agree (the late row gone) and the watermark is exactly the upper bound: the month goes.
    await tamper((q) => q.execute(sql`DELETE FROM audit_logs WHERE id = ${late}::uuid`));
    r = await runRetention(SCOPE);
    expect(r).toMatchObject({ auditMonths: 1, auditMonthsRefused: 0 });
    expect(await exists()).toBe(false);
    madeParts.splice(madeParts.indexOf(name), 1);

    // The chain still verifies: the dropped month's objects are walked through their manifests.
    const v = await verifyAuditExport(SCOPE, { now });
    expect(v).toMatchObject({ ok: true, checked: 0, retired: 2 });
  });
});

describe("[P5-07] recordAudit is the only writer of audit_logs in the app (Q1)", () => {
  it("no other source file inserts into audit_logs (so every exported meta is scrubbed)", () => {
    const root = path.resolve(__dirname, "../../src");
    const writers: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          const text = readFileSync(p, "utf8");
          if (/insert\(\s*auditLogs\s*\)|INSERT\s+INTO\s+(public\.)?audit_logs\b/i.test(text))
            writers.push(path.relative(root, p));
        }
      }
    };
    walk(root);
    expect(writers).toEqual([path.join("server", "services", "audit.ts")]);
  });
});
