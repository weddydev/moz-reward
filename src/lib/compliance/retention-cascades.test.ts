import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * FOLLOWUPS "[P5-06, P4-10 D2 security review LOW 4]" (COMPLIANCE §2.6): the retention guards refuse an
 * early delete by `moz_worker`, but a foreign-key cascade runs as the table owner, so deleting a parent
 * removes guarded children whatever their age. This test lists every `ON DELETE CASCADE` into a guarded
 * table and pins every code path that deletes one of those parents, with why the early removal is fine:
 * the parent itself is legitimately gone and no rule asks to keep the child longer. A new delete of a
 * parent fails here until it is checked (guard the parent, or make the child's guard cascade-aware).
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const migrations = readdirSync(join(ROOT, "drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => [f, read(`drizzle/${f}`).replace(/--.*$/gm, "")] as const);

/** Tables with a `*_retention_guard` BEFORE DELETE trigger. */
export function guardedTables(files: readonly (readonly [string, string])[]): string[] {
  const out = new Set<string>();
  for (const [, sql] of files)
    for (const m of sql.matchAll(
      /CREATE TRIGGER \w+_retention_guard BEFORE DELETE ON (?:public\.)?"?(\w+)"?/gi,
    ))
      out.add(m[1] ?? "");
  return [...out].sort();
}

/** "parent → child" for each ON DELETE CASCADE foreign key into a guarded table. */
export function cascadesInto(
  files: readonly (readonly [string, string])[],
  guarded: readonly string[],
): string[] {
  const out = new Set<string>();
  const named = new Map<string, string>(); // constraint → "parent → child", in migration order
  for (const [, sql] of files) {
    for (const m of sql.matchAll(
      /ALTER TABLE "?(\w+)"? (?:ADD CONSTRAINT "?(\w+)"? FOREIGN KEY[^;]*?REFERENCES "?(?:public"?\.)?"?(\w+)"?[^;]*?ON DELETE cascade|DROP CONSTRAINT (?:IF EXISTS )?"?(\w+)"?)/gi,
    )) {
      const [, child = "", added, parent, dropped] = m;
      if (dropped) named.delete(dropped);
      else if (added && guarded.includes(child)) named.set(added, `${parent} → ${child}`);
    }
    for (const t of sql.matchAll(/CREATE TABLE[^(]*?"?(\w+)"?\s*\(([\s\S]*?)\);/g))
      if (guarded.includes(t[1] ?? ""))
        for (const r of (t[2] ?? "").matchAll(
          /REFERENCES\s+(?:public\.)?"?(\w+)"?[^,]*?ON DELETE CASCADE/gi,
        ))
          out.add(`${r[1]} → ${t[1]}`);
  }
  for (const c of named.values()) out.add(c);
  return [...out].sort();
}

const camel = (t: string) => t.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/**
 * "file: parent" for each delete of a parent table in TypeScript (drizzle or SQL text) and SQL functions. A table object
 * may be reached through a namespace (`schema.shops`) or sit inside a `sql` template (`DELETE FROM ${shops}`). A delete
 * whose table can't be read from the code (`${sql.identifier(name)}`, `format('DELETE FROM %I')`) is listed as it is written.
 */
export function parentDeletes(
  files: readonly (readonly [string, string])[],
  parents: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const [file, code] of files) {
    for (const [, name = ""] of code.matchAll(/\.delete\(\s*(?:\w+\.)*(\w+)\s*\)/g))
      for (const p of parents) if (camel(p) === name) out.add(`${file}: ${p}`);
    for (const [, expr = ""] of code.matchAll(/DELETE\s+FROM\s+\$\{([^}]*)\}/gi)) {
      const name = /^\s*(?:\w+\.)*(\w+)\s*$/.exec(expr)?.[1] ?? "";
      const parent = parents.find((p) => camel(p) === name);
      out.add(`${file}: ${parent ?? `\${${expr.trim()}}`}`);
    }
    for (const [, how = ""] of code.matchAll(/DELETE\s+FROM\s+(%\w|'\s*\|\|)/gi))
      out.add(`${file}: ${how}`);
    for (const [, name = ""] of code.matchAll(/DELETE\s+FROM\s+(?:public\.)?"?(\w+)"?/gi))
      if (parents.includes(name.toLowerCase())) out.add(`${file}: ${name.toLowerCase()}`);
  }
  return [...out].sort();
}

const sources = (dir: string): [string, string][] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((f) => `${dir}/${f.split("\\").join("/")}`)
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && !f.includes("/testing/"))
    .map((f) => [f, read(f)]);

describe("[P5-06] cascades into retention-guarded tables (COMPLIANCE §2.6)", () => {
  const guarded = guardedTables(migrations);
  const cascades = cascadesInto(migrations, guarded);
  const parents = [...new Set(cascades.map((c) => c.split(" → ")[0] ?? ""))].sort();

  it("[P5-06] the checks see a seeded cascade and a seeded parent delete (red first)", () => {
    const seeded = [
      [
        "x.sql",
        'CREATE TRIGGER notes_retention_guard BEFORE DELETE ON notes FOR EACH ROW EXECUTE FUNCTION g();\nALTER TABLE "notes" ADD CONSTRAINT "n_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;',
      ],
    ] as const;
    expect(cascadesInto(seeded, guardedTables(seeded))).toEqual(["shops → notes"]);
    const dropped = [...seeded, ["y.sql", 'ALTER TABLE "notes" DROP CONSTRAINT "n_fk";']] as const;
    expect(cascadesInto(dropped, guardedTables(dropped))).toEqual([]);
    expect(parentDeletes([["a.ts", "await tx.delete(shops).where(x)"]], ["shops"])).toEqual([
      "a.ts: shops",
    ]);
    for (const [code, found] of [
      ["await tx.delete(schema.shops).where(x)", "shops"],
      ["sql`DELETE FROM ${shops} WHERE id = 1`", "shops"],
      ["sql`DELETE FROM ${schema.shops} WHERE id = 1`", "shops"],
      ["sql`DELETE FROM ${sql.identifier(table)} WHERE id = 1`", "${sql.identifier(table)}"],
      ["EXECUTE format('DELETE FROM %I WHERE id = 1', t);", "%I"],
      ["EXECUTE 'DELETE FROM ' || t;", "' ||"],
    ] as const)
      expect(parentDeletes([["a.ts", code]], ["shops"]), code).toEqual([`a.ts: ${found}`]);
  });

  it("[P5-06] the guarded tables and the cascades into them are these", () => {
    expect(guarded.length).toBeGreaterThan(15);
    expect(cascades).toEqual([
      "applications → application_notes",
      "broadcasts → broadcast_shops",
      "customer_profiles → monthly_recaps",
      "memberships → feedback",
      "memberships → game_sessions",
      "memberships → phone_reveals",
      "memberships → point_requests",
      "memberships → points_expiry_warnings",
      "memberships → private_offer_targets",
      "memberships → private_offers",
      "memberships → referrals",
      "memberships → suggestions",
      "offers → offer_claims",
      "offers → private_offer_targets",
      "offers → private_offers",
      "offers → saved_offers",
      "private_offers → private_offer_flags",
      "push_subscriptions → push_deliveries",
      "receipts → fraud_award_events",
      "shops → broadcast_shops",
      "shops → feedback",
      "shops → fraud_shop_award_days",
      "shops → fraud_staff_customer_weeks",
      "shops → game_sessions",
      "shops → moderation_items",
      "shops → offer_claims",
      "shops → phone_reveals",
      "shops → point_requests",
      "shops → private_offer_flags",
      "shops → private_offer_targets",
      "shops → private_offers",
      "shops → referrals",
      "shops → suggestions",
      "users → age_refusals",
      // P5-01 (C-314): a complaint goes with its account; no production path deletes a user (erasure keeps the row
      // and nulls the text), so only the seeds' account deletes reach it.
      "users → data_complaints",
      "users → data_requests",
      "users → device_signals",
      "users → fraud_customer_days",
      "users → fraud_staff_customer_weeks",
      "users → game_sessions",
      "users → listing_reveals",
      "users → listings",
      "users → marketing_push_ledger",
      // P5-14: an emailed password link's record goes with its account; the guard lets that through and nothing else.
      "users → password_resets",
      "users → point_requests",
      "users → push_deliveries",
      "users → saved_offers",
    ]);
  });

  it("[P5-06] only these paths delete a parent, none a user, a shop, a membership or a profile in production", () => {
    const deletes = parentDeletes([...sources("src"), ...migrations], parents);
    expect(deletes).toEqual([
      // Erasure (each version of customer_erase): the person's private offers go, voided as on leaving (C-71);
      // their review-rule flags go with them; the moderation item a flag opened stays (it cascades only from shops).
      "0079_p2_13_h2_offer_claims.sql: private_offers",
      "0082_p3_01_data_rights.sql: private_offers",
      "0084_p3_03_feedback_replies.sql: private_offers",
      "0093_p2_c_close_erasure_admin_invites.sql: private_offers",
      // A subscription goes on sign-out, revocation, a dead endpoint (410), retention and erasure; its delivery
      // rows (kept at most 30 days, no rule keeps them longer) go with it. The 5-per-7 cap reads the user-keyed
      // marketing_push_ledger, which no production path cascades.
      "0099_p3_07_push_foundations.sql: push_subscriptions",
      "0120_p2_c_erasure_whole_address.sql: private_offers",
      "0153_p5_14_staff_reenrol.sql: private_offers",
      "0159_p5_14_password_resets.sql: private_offers",
      // W7: what a Play reviewer left, the fixed review account only.
      "0169_w7_review_account.sql: push_subscriptions",
      // Staging demo reset and load-test data only (seeds): users and shops of seeded accounts.
      "src/server/db/demo-seed.ts: shops",
      "src/server/db/demo-seed.ts: users",
      "src/server/db/load-seed.ts: shops",
      "src/server/db/load-seed.ts: users",
      // A draft offer: nothing can be claimed, saved or targeted before it is published.
      "src/server/repos/offers.ts: offers",
      "src/server/repos/outbox.ts: ${outbox}", // the outbox's own sweep: no guarded table hangs on it
      "src/server/repos/push-dispatch.ts: push_subscriptions",
      "src/server/repos/push-subscriptions.ts: push_subscriptions",
      // Retention purges whose children share the parent's window: rejected applications (12 months) and their
      // notes, broadcasts (24 months) and their shop list, private offers (24 months) and their targets and flags.
      "src/server/repos/retention.ts: applications",
      "src/server/repos/retention.ts: broadcasts",
      "src/server/repos/retention.ts: private_offers",
      "src/server/repos/retention.ts: push_subscriptions",
      // A closed shop's archive (30 days after closing, P2-12) removes its receipts; their fraud award events
      // describe awards at a shop that no longer exists and go with them (the fraud flags themselves stay).
      "src/server/repos/shop-archive.ts: receipts",
    ]);
  });
});
