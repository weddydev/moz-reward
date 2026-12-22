import "server-only";
import { randomBytes } from "node:crypto";
import { type Keyring, openField, sealField } from "@/server/security/field-crypto";
import { profilePhoneContext } from "@/server/security/field-keys";
import { phoneBlindIndexWith } from "@/server/services/phone";
import {
  type Cell,
  type ExportTransform,
  type ImportTransform,
  MOVE_PLAN,
  type MovedKey,
  type MoveRule,
} from "./plan";

/**
 * TEMPORARY (T-34, removed after P6-01). Applies the move plan to one row (fu-B-p601tool; plan §2, §5). Pure: keys,
 * ids and times come in with the context. Every value is Postgres text in UTC, so no microsecond is lost to a JS
 * `Date`. Errors name the table and column only, never a value.
 */
export type Row = Readonly<Record<string, string | null>>;

export type ExportContext = {
  /** Staging's keyring, retired keys included. */
  readonly keyring: Keyring;
  readonly exportedAt: string;
  /** Everyone whose `users` row goes along, tombstones included. */
  readonly movedUsers: ReadonlySet<string>;
  readonly movedUploads: ReadonlySet<string>;
};

export type ImportContext = {
  /** Production's keyring and blind-index purpose key. */
  readonly keyring: Keyring;
  readonly blindIndexKey: Buffer;
  /** Production's address of a moved upload's display variant. */
  readonly photoUrl: (uploadId: string) => string;
  /** Shop id → when it was suspended on staging for the move. */
  readonly suspendedAt: ReadonlyMap<string, string>;
  readonly launchAt: string;
};

export type ImportedRow = {
  /** The INSERT's values (the plan's `sql` cells are added by the importer). */
  readonly insert: Row;
  /** The values of the UPDATE that follows the inserts. */
  readonly update: Row;
};

const get = (row: Row, column: string): string | null => {
  const v = row[column];
  if (v === undefined) throw new Error(`${column}: missing from the row`);
  return v;
};
const need = (row: Row, column: string): string => {
  const v = get(row, column);
  if (v === null) throw new Error(`${column}: empty`);
  return v;
};

type ExportFn = (row: Row, column: string, ctx: ExportContext) => string | null;
const EXPORT: Readonly<Record<ExportTransform, ExportFn>> = {
  blank: () => null,
  openPhone(row, _column, ctx) {
    const ciphertext = get(row, "phoneEnc");
    const keyId = get(row, "phoneKeyId");
    if (ciphertext === null) return null;
    if (keyId === null) throw new Error("phoneEnc: sealed without its key id");
    return openField(ctx.keyring, { keyId, ciphertext }, profilePhoneContext(need(row, "userId")));
  },
  marketingChoice(row, column) {
    const v = get(row, column);
    if (v === "false" || v === null) return v;
    if (v === "true") return null;
    throw new Error("marketing answer: not a boolean's text");
  },
  movedUser(row, column, ctx) {
    const id = get(row, column);
    return id !== null && ctx.movedUsers.has(id) ? id : null;
  },
  movedUpload(row, column, ctx) {
    const id = get(row, column);
    return id !== null && ctx.movedUploads.has(id) ? id : null;
  },
  erasedEmail: (row) => `erased+${need(row, "id")}@erased.invalid`,
  erasedAt: (row, column, ctx) => get(row, column) ?? ctx.exportedAt,
};

type ImportFn = (row: Row, column: string, ctx: ImportContext) => string | null;
const IMPORT: Readonly<Record<ImportTransform, ImportFn>> = {
  // `phoneEnc` holds the plain number inside the archive (`openPhone`).
  sealPhone(row, _column, ctx) {
    const phone = get(row, "phoneEnc");
    return phone === null
      ? null
      : sealField(ctx.keyring, phone, profilePhoneContext(need(row, "userId"))).ciphertext;
  },
  phoneKeyId: (row, _column, ctx) => (get(row, "phoneEnc") === null ? null : ctx.keyring.current),
  phoneHash(row, _column, ctx) {
    const phone = get(row, "phoneEnc");
    return phone === null ? null : phoneBlindIndexWith(ctx.blindIndexKey, phone);
  },
  photoUrl(row, column, ctx) {
    const id = get(row, column === "logoUrl" ? "logoUploadId" : "coverUploadId");
    return id === null ? null : ctx.photoUrl(id);
  },
  rewardExpiry(row, column, ctx) {
    const suspendedAt = ctx.suspendedAt.get(need(row, "shopId"));
    if (suspendedAt === undefined) throw new Error("when its shop was suspended isn't known");
    return movedRewardExpiry({
      expiresAt: need(row, column),
      redeemedAt: get(row, "redeemedAt"),
      suspendedAt,
      launchAt: ctx.launchAt,
    });
  },
  randomHash: () => randomBytes(32).toString("hex"),
  // Whatever the archive says: the importer reads the archived row to find the active owner.
  inactive: () => "false",
};

/** Runs `fn` for one column; what it throws names the table and column. */
function at<T>(table: string, column: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new Error(`${table}.${column}: ${e instanceof Error ? e.message : "failed"}`, {
      cause: e,
    });
  }
}

/** True for a column that travels in the archive. */
export const travels = (cell: Cell): boolean => !cell.omit && cell.sql === undefined;

/** One source row as it enters the archive, or null when an excluded person's row stays behind (plan §5). */
export function exportRow(
  table: MovedKey,
  row: Row,
  who: "moves" | "excluded",
  ctx: ExportContext,
): Row | null {
  const rule: MoveRule = MOVE_PLAN[table];
  for (const column of Object.keys(row))
    if (!Object.hasOwn(rule.columns, column))
      throw new Error(`${table}.${column}: not in the move plan`);
  let excluded: Readonly<Record<string, Cell>> = {};
  if (who === "excluded") {
    if (rule.person === "none") throw new Error(`${table}: holds no person to leave out`);
    if (rule.person.excluded === "skip") return null;
    if (rule.person.excluded !== "keep") excluded = rule.person.excluded;
  }
  const out: Record<string, string | null> = {};
  for (const [column, planned] of Object.entries(rule.columns)) {
    if (!travels(planned)) continue;
    const cell = excluded[column] ?? planned;
    out[column] = at(table, column, () => {
      if (cell.set !== undefined) return cell.set;
      return cell.export ? EXPORT[cell.export](row, column, ctx) : get(row, column);
    });
  }
  return out;
}

/** One archived row as production writes it. The plan's fixed values win over whatever the archive says. */
export function importRow(table: MovedKey, row: Row, ctx: ImportContext): ImportedRow {
  const rule: MoveRule = MOVE_PLAN[table];
  for (const column of Object.keys(row)) {
    const cell = Object.hasOwn(rule.columns, column) ? rule.columns[column] : undefined;
    if (!cell || !travels(cell)) throw new Error(`${table}.${column}: not a column that moves`);
  }
  const insert: Record<string, string | null> = {};
  const update: Record<string, string | null> = {};
  for (const [column, cell] of Object.entries(rule.columns)) {
    if (!travels(cell)) continue;
    (cell.update ? update : insert)[column] = at(table, column, () => {
      if (cell.set !== undefined) return cell.set;
      return cell.import ? IMPORT[cell.import](row, column, ctx) : get(row, column);
    });
  }
  return { insert, update };
}

/**
 * An archived row of someone erased on production since: only what a tombstone keeps, as the exporter would have sent
 * it, so the import never brings them back. Null: the row isn't written. (`users` and `customer_profiles` rows are
 * production's own by then; the importer doesn't write them either.)
 */
export function erasedHere(table: MovedKey, row: Row): Row | null {
  const rule: MoveRule = MOVE_PLAN[table];
  if (rule.person === "none" || rule.person.excluded === "keep") return row;
  if (rule.person.excluded === "skip") return null;
  const fixed = Object.entries(rule.person.excluded).flatMap(([c, cell]) =>
    cell.set === undefined ? [] : [[c, cell.set] as const],
  );
  return { ...row, ...Object.fromEntries(fixed) };
}

// ── Time, in microseconds ─────────────────────────────────────────────────────────────────────────────────────
export const UTC_TEXT = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?\+00$/;

/** Postgres's text of a timestamptz in a UTC session, as microseconds since 1970. */
function micros(text: string): bigint {
  const m = UTC_TEXT.exec(text);
  const ms = m ? Date.parse(`${m[1] ?? ""}T${m[2] ?? ""}Z`) : Number.NaN;
  if (Number.isNaN(ms)) throw new Error("not a UTC timestamp as Postgres writes it");
  return BigInt(ms) * 1000n + BigInt((m?.[3] ?? "").padEnd(6, "0"));
}

/** A moment as Postgres writes a timestamptz in a UTC session. */
export const utcOf = (at: Date): string => utcText(BigInt(at.getTime()) * 1000n);

function utcText(value: bigint): string {
  const seconds = value / 1_000_000n;
  const whole = new Date(Number(seconds) * 1000).toISOString().slice(0, 19).replace("T", " ");
  const fraction = (value % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""}+00`;
}

/**
 * A moved reward's expiry (review point 14): a reward still open when its shop was suspended for the move gets
 * exactly the time until launch added, as a normal restore does (C-109, `rewards_guard`). A redeemed or already
 * expired one keeps its own.
 */
export function movedRewardExpiry(r: {
  expiresAt: string;
  redeemedAt: string | null;
  suspendedAt: string;
  launchAt: string;
}): string {
  const suspended = micros(r.suspendedAt);
  const pause = micros(r.launchAt) - suspended;
  if (pause < 0n) throw new Error("the launch is before the suspension");
  const expires = micros(r.expiresAt);
  return r.redeemedAt === null && expires > suspended ? utcText(expires + pause) : r.expiresAt;
}
