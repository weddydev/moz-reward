import "server-only";
import { sql } from "drizzle-orm";
import { systemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { ENCRYPTED_FIELDS, keyIdCounts } from "@/server/jobs/reencrypt";
import { poolFor, transaction } from "@/server/repos/_base";
import { openField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { lookupKeyId } from "@/server/security/key-rotation";
import type { Purpose } from "@/server/security/keys";
import { audit } from "@/server/services/audit";

/**
 * Lookup-key rotation (P5-14, SECURITY §7, RUNBOOK §62): after a new `BLIND_INDEX_KEY`, `pnpm keys:rehash` makes every
 * phone's lookup value (`customer_profiles.phone_hash`) again from the sealed phone. Same shape as `reencrypt.ts`: rows
 * in primary-key order, each batch its own transaction under `FOR UPDATE`, one audit row per batch that changed
 * something. No SQL can tell an old hash from a new one, so every phone is opened and compared, and only a differing
 * value is written: an interruption loses at most the batch in flight and a second run changes nothing.
 *
 * Before any write it checks that (1) every `*_hash` / `*_key` column in the database is in `HASH_COLUMNS`, so a new
 * lookup column can't be forgotten in a rotation, and (2) every data-key id in use is in the keyring.
 */

/**
 * Where each `*_hash` / `*_key` column's value comes from: a purpose of `BLIND_INDEX_KEY` (what a rotation does to it is
 * in `ROTATION`), or `not:` something that key has no part in.
 */
const HASH_COLUMNS: Readonly<Record<string, Purpose | `not: ${string}`>> = {
  "customer_profiles.phone_hash": "blind-index",
  "account_recoveries.new_email_key": "email-key",
  "audit_logs.ip_hash": "ip-hash",
  "redemption_codes.code_hash": "redeem-code",
  "device_signals.fp_hash": "device-fp",
  "device_signals.ip_hash": "device-ip",
  "account_recoveries.cancel_token_hash": "not: SHA-256 of a random token",
  "account_recoveries.confirm_token_hash": "not: SHA-256 of a random token",
  "admin_invites.token_hash": "not: SHA-256 of a random token",
  "data_requests.link_token_hash": "not: SHA-256 of a random token",
  "password_resets.token_hash": "not: SHA-256 of a random token",
  "staff_invites.token_hash": "not: SHA-256 of a random token",
  "marketing_consents.wording_hash": "not: SHA-256 of the wording",
  "notification_category_consents.wording_hash": "not: SHA-256 of the wording",
  "game_sessions.payload_hash": "not: SHA-256 of the submitted game",
  "audit_export_batches.prev_hash": "not: SHA-256 chain over the stored audit rows",
  "audit_export_batches.last_hash": "not: SHA-256 chain over the stored audit rows",
  "audit_export_batches.object_key": "not: a storage path",
  "credit_notes.pdf_key": "not: a storage path",
  "customer_exports.file_key": "not: a storage path",
  "data_requests.file_key": "not: a storage path",
  "invoices.pdf_key": "not: a storage path",
  "nfc_tag_batches.sheet_key": "not: a storage path",
  "receipts.pdf_key": "not: a storage path",
  "feedback.idempotency_key": "not: a request id",
  "ledger_entries.idempotency_key": "not: a request id",
  "point_requests.idempotency_key": "not: a request id",
  "passkeys.public_key": "not: the passkey's own public key",
};

export class RehashError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RehashError";
  }
}

const SCOPE = systemScope("lookup-key rotation: re-hashes every customer's phone");
const DEFAULT_BATCH = 500;
/** Phones left on another key after a pass were written by a process still on the old one; try again. */
const MAX_PASSES = 3;
const PHONE_FIELDS = ENCRYPTED_FIELDS.filter((f) => f.table === "customer_profiles");

/**
 * `*_hash` / `*_key` columns that `HASH_COLUMNS` doesn't list, and listed ones that are gone. Reads the catalogue, not
 * `information_schema`, which hides the columns this role can't read; a partition's columns count once, on its parent.
 */
export async function unlistedHashColumns(): Promise<string[]> {
  const rows = await poolFor(SCOPE).execute<{ name: string }>(sql`
    SELECT c.relname || '.' || a.attname AS name
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND a.attnum > 0 AND NOT a.attisdropped
      AND (a.attname LIKE '%\\_hash' OR a.attname LIKE '%\\_key')
    ORDER BY 1`);
  const present = new Set(rows.map((r) => r.name));
  return [
    ...[...present].filter((n) => !Object.hasOwn(HASH_COLUMNS, n)).map((n) => `${n} is not listed`),
    ...Object.keys(HASH_COLUMNS)
      .filter((n) => !present.has(n))
      .map((n) => `${n} is listed but the column is missing`),
  ];
}

/** The checks before any write; throws `RehashError` with nothing changed. A dry run makes them too. */
export async function rehashPreflight(): Promise<void> {
  const unlisted = await unlistedHashColumns();
  if (unlisted.length > 0)
    throw new RehashError(
      `HASH_COLUMNS (src/server/jobs/rehash.ts) and the database differ: ${unlisted.join("; ")}. Nothing was changed.`,
    );
  const ring = fieldKeyring();
  for (const byKey of Object.values(await keyIdCounts(PHONE_FIELDS)))
    for (const [keyId, n] of Object.entries(byKey))
      if (!ring.keys.has(keyId))
        throw new RehashError(
          `${String(n)} phone(s) are sealed under data key id "${keyId}", which is not in the keyring ` +
            `(DATA_ENCRYPTION_KEY + DATA_ENCRYPTION_OLD_KEYS, RUNBOOK §18). Nothing was changed.`,
        );
}

type PhoneRow = { pk: string; enc: string; key_id: string; hash: string };

const phonesAfter = (after: string | null, limit: number) => sql`
  SELECT user_id::text AS pk, phone_enc AS enc, phone_key_id AS key_id, phone_hash AS hash
  FROM customer_profiles
  WHERE phone_enc IS NOT NULL ${after === null ? sql`` : sql`AND user_id > ${after}::uuid`}
  ORDER BY user_id LIMIT ${limit}`;

/** The rows whose stored hash isn't the current key's, with the right one. Throws on a value that doesn't open. */
function staleOf(rows: readonly PhoneRow[]): { pk: string; hash: string }[] {
  return rows.flatMap((r) => {
    let phone: string;
    try {
      phone = openField(
        fieldKeyring(),
        { keyId: r.key_id, ciphertext: r.enc },
        profilePhoneContext(r.pk),
      );
    } catch (err) {
      throw new RehashError(
        `customer_profiles.phone_enc row ${r.pk} (key id "${r.key_id}") does not open: ${(err as Error).message}. This batch changed nothing.`,
      );
    }
    const hash = phoneBlindIndex(phone);
    return hash === r.hash ? [] : [{ pk: r.pk, hash }];
  });
}

/** Opens every phone and counts those hashed with another key than the current one. Writes and locks nothing. */
export async function phoneHashState(
  batchSize = DEFAULT_BATCH,
): Promise<{ phones: number; stale: number }> {
  let after: string | null = null;
  let phones = 0;
  let stale = 0;
  for (;;) {
    const rows: PhoneRow[] = [
      ...(await poolFor(SCOPE).execute<PhoneRow>(phonesAfter(after, batchSize))),
    ];
    const last = rows.at(-1);
    if (!last) return { phones, stale };
    phones += rows.length;
    stale += staleOf(rows).length;
    after = last.pk;
  }
}

/** Account recoveries still in progress, by status. They keep the email key they were opened with (guard 0073). */
export async function liveRecoveries(): Promise<{ open: number; approved: number }> {
  const [row] = await poolFor(SCOPE).execute<{ open: number; approved: number }>(sql`
    SELECT count(*) FILTER (WHERE status = 'open')::int AS open,
           count(*) FILTER (WHERE status = 'approved')::int AS approved
    FROM account_recoveries WHERE status IN ('open', 'approved')`);
  return { open: row?.open ?? 0, approved: row?.approved ?? 0 };
}

async function rehashBatch(
  tx: Transaction,
  after: string | null,
  limit: number,
): Promise<{ last: string | null; rehashed: number }> {
  const rows = [...(await tx.execute<PhoneRow>(sql`${phonesAfter(after, limit)} FOR UPDATE`))];
  const last = rows.at(-1)?.pk ?? null;
  const stale = staleOf(rows);
  if (stale.length === 0) return { last, rehashed: 0 };
  const values = stale.map((r) => sql`(${r.pk}::uuid, ${r.hash})`);
  const updated = await tx.execute(sql`
    UPDATE customer_profiles AS t SET phone_hash = v.hash
    FROM (VALUES ${sql.join(values, sql`, `)}) AS v(pk, hash)
    WHERE t.user_id = v.pk AND t.phone_enc IS NOT NULL`);
  await audit(tx, {
    actor: SCOPE,
    action: "keys.rehash",
    entity: "customer_profiles",
    meta: { column: "phone_hash", rows: updated.count, toKeyId: lookupKeyId() },
  });
  return { last, rehashed: updated.count };
}

export type RehashOptions = {
  batchSize?: number;
  /** Tests only: runs inside each batch's transaction after its write; throwing rolls that batch back. */
  onBatch?: (batch: number) => Promise<void>;
};
export type RehashResult = {
  lookupKeyId: string;
  /** Values written, over every pass. */
  rehashed: number;
  batches: number;
  /** Phones stored, counted after the last pass. */
  phones: number;
  left: number;
};

/**
 * Re-hashes every phone with the current lookup key. Throws `RehashError` (nothing, or only the batch in flight, rolled
 * back) on an unlisted column, an unknown data-key id or a phone that doesn't open. `left` > 0 means phones hashed with
 * another key remain after the last pass: the caller must fail.
 */
export async function rehashPhones(opts: RehashOptions = {}): Promise<RehashResult> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000)
    throw new RehashError("batch size must be a whole number from 1 to 5000");
  await rehashPreflight();
  let rehashed = 0;
  let batches = 0;
  let state = { phones: 0, stale: 0 };
  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    let after: string | null = null;
    for (;;) {
      const from = after;
      const batch = await transaction(SCOPE, async (tx) => {
        const b = await rehashBatch(tx, from, batchSize);
        if (b.last !== null) await opts.onBatch?.(batches + 1);
        return b;
      });
      if (batch.last === null) break;
      rehashed += batch.rehashed;
      batches += 1;
      after = batch.last;
    }
    state = await phoneHashState(batchSize);
    if (state.stale === 0) break;
  }
  return {
    lookupKeyId: lookupKeyId(),
    rehashed,
    batches,
    phones: state.phones,
    left: state.stale,
  };
}
