import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REVERSAL_REASONS } from "@/server/db/schema/ledger";

/**
 * COMPLIANCE §2.7 row 2.7-01 (P5-06): the ledger holds no personal data, only ids, numbers and codes.
 * The database limits `ref` to known keys (`ledger_entries_ref_shape`, validated in 0037); this test
 * pins those keys and every place a `reason` is written, so `reason` stays a preset code, never free
 * text. Receipt initials kept after erasure: `tests/integration/erasure.test.ts` "[P5-06] a receipt keeps…".
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** The keys the newest `ledger_entries_ref_shape` CHECK allows. */
export function refKeys(migrations: [string, string][]): string[] {
  const adds = migrations.flatMap(([, sql]) =>
    [...sql.matchAll(/ADD CONSTRAINT "ledger_entries_ref_shape"[\s\S]*?ARRAY\[([^\]]*)\]/g)].map(
      (m) => m[1] ?? "",
    ),
  );
  return [...(adds.at(-1) ?? "").matchAll(/'(\w+)'/g)].map((m) => m[1] ?? "").sort();
}

/**
 * Each `reason` written into a ledger `ref`, as "file: value": inside `ref: {…}` or `ref = {…}` (a bare `reason` too),
 * or as any key of a `jsonb_build_object(…)`.
 */
export function refReasons(files: [string, string][]): string[] {
  return files.flatMap(([f, code]) => [
    ...[
      ...code.matchAll(
        /\bref\b(?::|\s*(?::[^={]+)?=)\s*\{[^}]*(?<!\.)\breason\b(?:\s*:\s*([^,}\s]+)|(?=\s*[,}]))/g,
      ),
    ].map((m) => `${f}: ${m[1] ?? "reason"}`),
    ...[
      ...code.matchAll(/jsonb_build_object\((?:[^()';]|'[^']*'|\([^()]*\))*?'reason',\s*([^,)]+)/g),
    ].map((m) => `${f}: ${(m[1] ?? "").trim()}`),
  ]);
}

/** Ledger code whose `ref` is not a plain `{…}` that the check above can read, or spreads another object into it. */
export function unreadRefs(files: [string, string][]): string[] {
  return files.flatMap(([f, code]) =>
    /ledgerEntr|LedgerType|insertLedger|ledger_entries/i.test(code)
      ? [
          ...code.matchAll(
            /(?<=[{,(]\s*)\bref:\s*(?![\s{])[^\n]+|^\s*ref,$|\bref:\s*\{[^}]*\.\.\.[^\n]*/gm,
          ),
        ].map((m) => `${f}: ${m[0].trim()}`)
      : [],
  );
}

const tree = (dir: string, ext: RegExp): [string, string][] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((f) => `${dir}/${f.split("\\").join("/")}`)
    .filter((f) => ext.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && !f.includes("/testing/"))
    .sort()
    .map((f) => [f, read(f)]);

describe("[P5-06] the ledger's ref holds ids, numbers and codes only (COMPLIANCE §2.7)", () => {
  const migrations = tree("drizzle", /\.sql$/);

  it("[P5-06] the checks see a seeded free-text reason and a new key (red first)", () => {
    expect(refReasons([["x.ts", "ref: { receiptId: r.id, reason: input.note }"]])).toEqual([
      "x.ts: input.note",
    ]);
    for (const [code, found] of [
      ["const ref = { receiptId: r.id, reason: input.note };", "input.note"],
      ["ref: { receiptId: r.id, reason }", "reason"],
      ["jsonb_build_object('receiptId', r.id, 'reason', p_note)", "p_note"],
    ] as const)
      expect(refReasons([["x.ts", code]]), code).toEqual([`x.ts: ${found}`]);
    for (const ref of ["ref: refFor(input),", "ref: { ...extra, requestId },"])
      expect(unreadRefs([["x.ts", `tx.insert(ledgerEntries).values({ ${ref}\n})`]])).toEqual([
        `x.ts: ${ref}`,
      ]);
    expect(
      refKeys([
        ["a.sql", `ADD CONSTRAINT "ledger_entries_ref_shape" CHECK (ref - ARRAY['reason'] = '{}')`],
        [
          "b.sql",
          `ADD CONSTRAINT "ledger_entries_ref_shape" CHECK (ref - ARRAY['reason', 'note'] = '{}')`,
        ],
      ]),
    ).toEqual(["note", "reason"]);
  });

  it("[P5-06] the database allows only id, number and code keys", () => {
    expect(refKeys(migrations)).toEqual([
      "base", // gold before a multiplier (number)
      "ingots", // opening-balance ingots (number)
      "multiplierPercent",
      "reason", // a code: see below
      "receiptId",
      "redemptionId",
      "requestId",
      "rewardId",
      "version", // programme version (number)
    ]);
  });

  it("[P5-06] every reason written is a preset code", () => {
    const reasons = refReasons([...tree("src", /\.tsx?$/), ...migrations]).sort();
    expect(reasons).toEqual([
      "drizzle/0031_points_expiry.sql: 'left'", // expiry when the member leaves
      "drizzle/0141_p5_07_audit_export.sql: 'count_mismatch'", // not the ledger: why an audit month isn't dropped
      "drizzle/0141_p5_07_audit_export.sql: 'not_exported'", // the same answer, its other code
      'src/server/db/demo-engagement.ts: "opening"', // demo seed's opening balance
      'src/server/db/demo-seed.ts: "opening"',
      "src/server/db/load-seed.ts: 'opening'", // load-test seed (SQL text)
      "src/server/services/approvals.ts: input.reason", // a reversal: typed ReversalReason
    ]);
    // Read by hand: none of them carries a reason.
    expect(unreadRefs(tree("src", /\.tsx?$/)).sort()).toEqual([
      "src/server/db/schema/ledger.ts: ref: jsonb().$type<Record<string, string | number | boolean>>().notNull().default({}),", // the column
      "src/server/repos/integrity.ts: ref: ledgerEntries.ref,", // the integrity check reads it
      "src/server/repos/integrity.ts: ref: r.ref,", // the same read
      "src/server/repos/points-expiry.ts: ref: input.programVersion === null ? {} : { version: input.programVersion },",
      "src/server/services/approvals.ts: ref,", // the `const ref = {…}` above it, which refReasons reads
    ]);
    // The reversal's input is the ReversalReason code, and both ways in check it against the list.
    expect(read("src/server/services/approvals.ts")).toMatch(
      /input:\s*\{\s*receiptId: string;\s*reason: ReversalReason\s*\}/,
    );
    for (const f of ["src/features/requests/input.ts", "src/features/admin/fraud/actions.ts"])
      expect(read(f), f).toMatch(/reason:\s*z\.enum\(REVERSAL_REASONS\)/);
    expect([...REVERSAL_REASONS]).toEqual(["refund", "mistake", "wrong_customer", "other"]);
  });
});
