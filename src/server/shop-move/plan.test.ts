import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { ENCRYPTED_FIELDS } from "@/server/jobs/reencrypt";
import {
  type Cell,
  INSERT_ORDER,
  isWritten,
  MOVE_PLAN,
  snake,
  type TableRule,
  updateRights,
  type WrittenRule,
} from "./plan";

/**
 * fu-B-p601tool step A (P6-01; docs/plans/fu-B-p601tool.md §3, §5): the move plan is checked against the Drizzle
 * schema and the migrations, so a new table, column, foreign key or erasure rule fails here until someone decides
 * what the move does with it.
 */
type ForeignKey = { columns: string[]; parent: string };
type SchemaTable = {
  key: string;
  name: string;
  columns: { key: string; notNull: boolean }[];
  fks: ForeignKey[];
};
type Plan = Readonly<Record<string, TableRule>>;
const plan: Plan = MOVE_PLAN;

// ── The migrations, as text ───────────────────────────────────────────────────────────────────────────────────
const migrations = readdirSync(join(process.cwd(), "drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(process.cwd(), "drizzle", f), "utf8").replace(/--.*$/gm, ""))
  .join("\n");
const camel = (s: string): string => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** Tables the migrations make and never drop, partitions left out (they follow their parent). */
function migrationTables(sql: string): string[] {
  const out = new Set<string>();
  for (const m of sql.matchAll(
    /(CREATE|DROP) TABLE (?:IF (?:NOT )?EXISTS )?(?:"?public"?\.)?"?(\w+)"?(?=\s*[(;]|\s+PARTITION|\s+CASCADE)(\s+PARTITION OF)?/gi,
  )) {
    if (m[1]?.toUpperCase() === "DROP") out.delete(m[2] ?? "");
    else if (!m[3]) out.add(m[2] ?? "");
  }
  return [...out].sort();
}

/** Foreign keys by child table, from the migrations: some (applications.shop_id) aren't in the Drizzle schema. */
function migrationForeignKeys(sql: string): Map<string, ForeignKey[]> {
  const named = new Map<string, ForeignKey & { child: string }>();
  for (const m of sql.matchAll(
    /ALTER TABLE "?(\w+)"? (?:ADD CONSTRAINT "?(\w+)"? FOREIGN KEY \(([^)]*)\) REFERENCES (?:"?public"?\.)?"?(\w+)"?|DROP CONSTRAINT (?:IF EXISTS )?"?(\w+)"?)/gi,
  )) {
    const [, child = "", added, columns = "", parent = "", dropped] = m;
    if (dropped) named.delete(dropped);
    else if (added)
      named.set(added, {
        child,
        parent,
        columns: columns.split(",").map((c) => camel(c.replace(/["\s]/g, ""))),
      });
  }
  const out = new Map<string, ForeignKey[]>();
  for (const { child, columns, parent } of named.values())
    out.set(child, [...(out.get(child) ?? []), { columns, parent }]);
  return out;
}

/** The body of the newest version of a function; "" when it isn't there, or isn't written as `AS $$ … $$;`. */
const lastFunction = (sql: string, name: string): string => {
  const newest = sql
    .split(/(?=CREATE (?:OR REPLACE )?FUNCTION )/)
    .filter((part) => /^CREATE .*?FUNCTION (?:public\.)?"?(\w+)"?\(/.exec(part)?.[1] === name)
    .at(-1);
  return /AS \$\$([\s\S]*?)\$\$;/.exec(newest ?? "")?.[1] ?? "";
};

/** What erasing a person does today: `customer_erase` and every trigger on `erased_at`, newest version of each. */
function erasure(sql: string): { deletes: string[]; updates: Map<string, Map<string, string>> } {
  const triggers = [
    ...sql.matchAll(
      /CREATE TRIGGER \w+ AFTER UPDATE OF erased_at ON \w+[\s\S]*?EXECUTE FUNCTION (?:public\.)?(\w+)\(/g,
    ),
  ].map((m) => m[1] ?? "");
  const deletes = new Set<string>();
  const updates = new Map<string, Map<string, string>>();
  for (const name of ["customer_erase", ...new Set(triggers)]) {
    const body = lastFunction(sql, name);
    if (!body) throw new Error(`${name}: function not found in the migrations`);
    for (const m of body.matchAll(/DELETE FROM public\.(\w+)/g)) deletes.add(m[1] ?? "");
    for (const m of body.matchAll(/UPDATE public\.(\w+) \w+\s+SET ([\s\S]*?)\s+WHERE/g)) {
      const set = updates.get(m[1] ?? "") ?? new Map<string, string>();
      // Commas inside brackets (md5(…), substr(…, 1, 22)) don't separate assignments.
      for (const part of (m[2] ?? "").split(/,(?![^(]*\))/)) {
        const [, column = "", value = ""] = /^\s*(\w+)\s*=\s*([\s\S]+?)\s*$/.exec(part) ?? [];
        set.set(column, value);
      }
      updates.set(m[1] ?? "", set);
    }
  }
  return { deletes: [...deletes].sort(), updates };
}

// ── The schema and the plan ───────────────────────────────────────────────────────────────────────────────────
const sqlKeys = migrationForeignKeys(migrations);
const tables: SchemaTable[] = Object.entries(schema).flatMap(([key, value]) => {
  if (!is(value, PgTable)) return [];
  const c = getTableConfig(value);
  return [
    {
      key,
      name: c.name,
      columns: c.columns.map((col) => ({ key: col.name, notNull: col.notNull })),
      fks: [
        ...c.foreignKeys.map((f) => {
          const ref = f.reference();
          return {
            columns: ref.columns.map((x) => x.name),
            parent: getTableConfig(ref.foreignTable).name,
          };
        }),
        ...(sqlKeys.get(c.name) ?? []),
      ],
    },
  ];
});
const byKey = new Map(tables.map((t) => [t.key, t]));
const keyOfName = new Map(tables.map((t) => [t.name, t.key]));
const nameOf = (key: string): string => byKey.get(key)?.name ?? "";
const written: [string, WrittenRule][] = Object.entries(plan).flatMap(([k, r]) =>
  isWritten(r) ? [[k, r] as [string, WrittenRule]] : [],
);
const moved = written.filter(([, r]) => r.how === "move");
const cells = (r: WrittenRule): [string, Cell][] => Object.entries(r.columns);

/** What the plan doesn't say about the schema, and what it says about things that aren't there. */
function gaps(all: readonly SchemaTable[], p: Plan): string[] {
  const out: string[] = [];
  for (const t of all) {
    const rule = p[t.key];
    if (!rule) out.push(`${t.name}: not in the plan`);
    else if (isWritten(rule))
      for (const c of t.columns)
        if (!(c.key in rule.columns)) out.push(`${t.name}.${snake(c.key)}: not in the plan`);
  }
  for (const [key, rule] of Object.entries(p)) {
    const t = all.find((x) => x.key === key);
    if (!t) out.push(`${key}: no such table`);
    else if (isWritten(rule))
      for (const c of Object.keys(rule.columns))
        if (!t.columns.some((x) => x.key === c)) out.push(`${t.name}.${c}: no such column`);
  }
  return out;
}

/** Foreign keys that the insert order or the plan's cells would break. */
function orderProblems(p: Plan, order: readonly string[]): string[] {
  const out = new Set<string>();
  for (const [i, key] of order.entries()) {
    const rule = p[key];
    if (!rule || !isWritten(rule)) continue;
    for (const fk of byKey.get(key)?.fks ?? []) {
      const at = order.indexOf(keyOfName.get(fk.parent) ?? "");
      if (at !== -1 && at < i) continue;
      // Not there yet: one of the key's columns must be empty at the insert (or filled by a later UPDATE).
      const empty = fk.columns.some((c) => {
        const cell = rule.columns[c];
        return cell !== undefined && ((at !== -1 && cell.update === true) || cell.set === null);
      });
      if (!empty) out.add(`${nameOf(key)}(${fk.columns.join(", ")}) → ${fk.parent}`);
    }
  }
  return [...out];
}

describe("[P6-01] move plan: nothing is forgotten", () => {
  it("[P6-01] every table is classified, and every column of a table the import writes", () => {
    expect(tables.length).toBeGreaterThanOrEqual(112);
    expect(gaps(tables, plan)).toEqual([]);
  });

  it("[P6-01] the check sees a new table, a new column and a stale entry (red first)", () => {
    const users = byKey.get("users");
    if (!users) throw new Error("no users table");
    const grown: SchemaTable[] = [
      ...tables.filter((t) => t.key !== "users" && t.key !== "ageRefusals"),
      { ...users, columns: [...users.columns, { key: "shoeSize", notNull: false }] },
      { key: "petNames", name: "pet_names", columns: [], fks: [] },
    ];
    expect(gaps(grown, plan).sort()).toEqual([
      "ageRefusals: no such table",
      "pet_names: not in the plan",
      "users.shoe_size: not in the plan",
    ]);
  });

  it("[P6-01] the schema has every table the migrations make, so none is missing from both", () => {
    expect(migrationTables("CREATE TABLE a (x int); CREATE TABLE a_1 PARTITION OF a;")).toEqual([
      "a",
    ]);
    expect(migrationTables("CREATE TABLE a (x int); DROP TABLE a;")).toEqual([]);
    expect(migrationTables(migrations)).toEqual(tables.map((t) => t.name).sort());
  });

  it("[P6-01] every table has a reason, and every column says one thing and why", () => {
    for (const [key, rule] of Object.entries(plan)) {
      expect(rule.why.length, key).toBeGreaterThan(10);
      if (!isWritten(rule)) continue;
      const tombstone =
        rule.how === "move" && rule.person !== "none" && typeof rule.person.excluded === "object"
          ? Object.entries(rule.person.excluded)
          : [];
      for (const [c, cell] of [...cells(rule), ...tombstone]) {
        const says = [
          cell.copy,
          cell.set !== undefined,
          cell.omit,
          cell.sql !== undefined,
          cell.given,
          cell.export !== undefined || cell.import !== undefined,
        ].filter(Boolean);
        expect(says, `${key}.${c}`).toHaveLength(1);
        if (!cell.copy) expect(cell.why?.length ?? 0, `${key}.${c}`).toBeGreaterThan(5);
      }
    }
  });
});

describe("[P6-01] move plan: the import can run it", () => {
  it("[P6-01] the insert order holds each written table once and satisfies every foreign key", () => {
    expect([...INSERT_ORDER].sort()).toEqual(written.map(([k]) => k).sort());
    expect(sqlKeys.get("applications")).toEqual([{ columns: ["shopId"], parent: "shops" }]);
    expect(orderProblems(plan, INSERT_ORDER)).toEqual([]);
  });

  it("[P6-01] the order check sees a child before its parent and a key to a table that stays (red first)", () => {
    const swapped = ["customerProfiles", ...INSERT_ORDER.filter((k) => k !== "customerProfiles")];
    expect(orderProblems(plan, swapped)).toEqual(["customer_profiles(userId) → users"]);
    const codes = MOVE_PLAN.redemptionCodes;
    const claims: Plan = {
      ...plan,
      redemptionCodes: { ...codes, columns: { ...codes.columns, offerClaimId: { copy: true } } },
    };
    expect(orderProblems(claims, INSERT_ORDER)).toEqual([
      "redemption_codes(offerClaimId) → offer_claims",
    ]);
  });

  it("[P6-01] the import role needs UPDATE on these columns and nothing else (review point 3)", () => {
    expect(updateRights()).toEqual({
      rewards: ["expires_at"],
      shop_receipt_counters: ["last_number"],
      shops: ["cover_upload_id", "cover_url", "logo_upload_id", "logo_url"],
    });
  });

  it("[P6-01] a NOT NULL column is never set to null", () => {
    const bad = written.flatMap(([key, rule]) =>
      (byKey.get(key)?.columns ?? [])
        .filter((c) => c.notNull && rule.columns[c.key]?.set === null)
        .map((c) => `${key}.${c.key}`),
    );
    expect(bad).toEqual([]);
  });

  it("[P6-01] an optional link to a user is emptied when that user isn't moved", () => {
    const loose = moved.flatMap(([key, rule]) => {
      const t = byKey.get(key);
      return (t?.fks ?? [])
        .filter((fk) => fk.parent === "users")
        .flatMap((fk) => fk.columns)
        .filter((c) => t?.columns.some((x) => x.key === c && !x.notNull))
        .filter((c) => rule.columns[c]?.set !== null && rule.columns[c]?.export !== "movedUser")
        .map((c) => `${key}.${c}`);
    });
    expect(loose).toEqual([]);
  });
});

describe("[P6-01] move plan: secrets stay on staging", () => {
  const SECRET = /(_hash|_key|_enc|_key_id|token|secret|password|tx_id)$/;

  it("[P6-01] a hash, key, token or transaction id is copied only with a written reason", () => {
    const copied = moved.flatMap(([key, rule]) =>
      cells(rule)
        .filter(([c, cell]) => SECRET.test(snake(c)) && cell.copy)
        .map(([c, cell]) => `${key}.${c}${cell.why ? "" : ": no reason"}`),
    );
    // Only the idempotency keys: random ids of a tap or a movement, no secret and bound to no environment.
    expect(copied.sort()).toEqual(["ledgerEntries.idempotencyKey", "pointRequests.idempotencyKey"]);
    const seen = moved.flatMap(([, rule]) => cells(rule).filter(([c]) => SECRET.test(snake(c))));
    expect(seen.map(([c]) => c)).toEqual(
      expect.arrayContaining(["phoneEnc", "phoneKeyId", "phoneHash", "codeHash", "txId", "pdfKey"]),
    );
  });

  it("[P6-01] every encrypted column of a moved table is opened on staging and sealed again on production", () => {
    let checked = 0;
    for (const f of ENCRYPTED_FIELDS) {
      const rule = plan[keyOfName.get(f.table) ?? ""];
      if (!rule || !isWritten(rule)) continue;
      const cell = (name: string) => cells(rule).find(([c]) => snake(c) === name)?.[1];
      expect(cell(f.enc)).toMatchObject({ export: "openPhone", import: "sealPhone" });
      expect(cell(f.keyId)).toMatchObject({ export: "blank", import: "phoneKeyId" });
      checked += 1;
    }
    expect(checked).toBe(1);
  });

  it("[P6-01] credentials, sessions and tokens are skipped tables", () => {
    for (const key of [
      "accounts",
      "sessions",
      "twoFactors",
      "passkeys",
      "verifications",
      "accountRecoveries",
      "passwordResets",
      "pushSubscriptions",
    ])
      expect(plan[key]?.how, key).toBe("skip");
  });

  it("[P6-01] an imported team member has no access and no extra permission", () => {
    const c = MOVE_PLAN.shopStaff.columns;
    expect([c.canRevealPhone.set, c.canManageOffers.set]).toEqual(["false", "false"]);
    // Travels, so the importer can tell which owner was active; production writes false (transform.test.ts).
    expect(c.active.import).toBe("inactive");
  });
});

describe("[P6-01] move plan: consent and birthday (review points 10, 11)", () => {
  it("[P6-01] a marketing answer goes through the choice transform and a carried no gets a fresh record", () => {
    expect(MOVE_PLAN.memberships.columns.marketingOptIn.export).toBe("marketingChoice");
    expect(plan.memberships).toMatchObject({ columns: { muted: { copy: true } } });
    expect(MOVE_PLAN.marketingConsents.how).toBe("fresh");
    expect(MOVE_PLAN.marketingConsents.columns.optedIn.set).toBe("false");
    // Stamped by the database's own trigger: the old date can't be carried.
    expect(MOVE_PLAN.marketingConsents.columns.createdAt.omit).toBe(true);
    expect(INSERT_ORDER.indexOf("marketingConsents")).toBeGreaterThan(
      INSERT_ORDER.indexOf("memberships"),
    );
  });

  it("[P6-01] no birthday moves, day or month", () => {
    expect(MOVE_PLAN.customerProfiles.columns.birthdayDay.set).toBeNull();
    expect(MOVE_PLAN.customerProfiles.columns.birthdayMonth.set).toBeNull();
  });
});

describe("[P6-01] move plan: someone who must not move (review point 9)", () => {
  const erased = erasure(migrations);

  it("[P6-01] every table with a row about a person says what happens to it", () => {
    const PERSON = /^(user|membership|referrerMembership|refereeMembership)Id$/;
    for (const [key, rule] of moved) {
      if (rule.how !== "move") continue;
      const about = byKey.get(key)?.columns.some((c) => PERSON.test(c.key)) ?? false;
      if (about || key === "users" || key === "applications")
        expect(rule.person, key).not.toBe("none");
      if (rule.person === "none") continue;
      for (const c of rule.person.columns) expect(Object.keys(rule.columns), key).toContain(c);
    }
  });

  it("[P6-01] the reader finds customer_erase and the erasure triggers", () => {
    expect(erased.deletes).toEqual(
      expect.arrayContaining(["age_refusals", "notification_preferences", "referral_codes"]),
    );
    expect(erased.updates.get("customer_profiles")?.size).toBeGreaterThan(10);
  });

  it("[P6-01] every moved table that erasure deletes from is skipped for them, and their application", () => {
    const skipped = moved.filter(
      ([, r]) => r.how === "move" && r.person !== "none" && r.person.excluded === "skip",
    );
    const deleted = moved.filter(([k]) => erased.deletes.includes(nameOf(k)));
    expect(deleted.map(([k]) => k).sort()).toEqual([
      "ageRefusals",
      "notificationPreferences",
      "referralCodes",
      "shopStaff",
    ]);
    expect(skipped.map(([k]) => k).sort()).toEqual(
      [...deleted.map(([k]) => k), "applications"].sort(),
    );
  });

  it("[P6-01] every column erasure changes on the person is changed the same way", () => {
    for (const key of ["users", "customerProfiles"] as const) {
      const tombstone: Readonly<Record<string, Cell>> = MOVE_PLAN[key].person.excluded;
      const set = erased.updates.get(nameOf(key)) ?? new Map<string, string>();
      expect(set.size).toBeGreaterThan(5);
      for (const [column, value] of set) {
        const cell = tombstone[camel(column)];
        const got =
          cell?.export === "erasedAt"
            ? "now()"
            : cell?.export === "erasedEmail"
              ? "'erased+' || v_user::text || '@erased.invalid'"
              : cell?.set === null
                ? "NULL"
                : cell?.set === "false"
                  ? "false"
                  : `'${cell?.set ?? "(nothing)"}'`;
        expect(got, `${key}.${column}`).toBe(value);
      }
    }
  });

  it("[P6-01] what else erasure changes in moved tables can't reach the archive", () => {
    const others = moved
      .map(([k]) => nameOf(k))
      .filter((n) => erased.updates.has(n) && n !== "users" && n !== "customer_profiles")
      .sort();
    // A new entry here means erasure clears something more: decide it in the plan first.
    expect(others).toEqual(["point_requests", "redemption_codes", "uploads"]);
    // Open requests and live codes aren't moved, the shop's note is emptied for everyone, no till photo moves.
    expect(MOVE_PLAN.pointRequests.rows).toContain("approved");
    expect(MOVE_PLAN.pointRequests.columns.rejectNote.set).toBeNull();
    expect(MOVE_PLAN.redemptionCodes.rows).toContain("confirmed");
    expect(MOVE_PLAN.receipts.columns.photoUploadId.set).toBeNull();
  });
});
