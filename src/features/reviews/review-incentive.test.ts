import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * COMPLIANCE §1 rows 1-02 and 1-06 (P5-06): nothing that gives a reward can see a review or a rating.
 * Static, over the whole `src` tree (pages and route handlers in `src/app` included) and every SQL
 * function in `drizzle/*.sql`. Extends P3-03's guard (`src/features/feedback/guard.test.ts`), which
 * covers the Feedback pages, the feedback actions and the TypeScript rating readers outside `src/app`.
 * The checks are pure functions over a { path: source } map, so each is proven red on a seeded
 * violation before it runs over the real tree.
 */
type Tree = ReadonlyMap<string, string>;

const SRC = join(process.cwd(), "src");
const DRIZZLE = join(process.cwd(), "drizzle");

/** Every non-test TypeScript module under `src`, keyed by its path from `src` (posix). */
function sourceTree(): Tree {
  const tree = new Map<string, string>();
  for (const f of readdirSync(SRC, { recursive: true, encoding: "utf8" }))
    if (/\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f))
      tree.set(f.split("\\").join("/"), readFileSync(join(SRC, f), "utf8"));
  return tree;
}

/**
 * The feedback and review side's data paths: its server actions and its `server/` code (star ratings,
 * review drafts, review help, the feedback inbox and alerts).
 */
const FEEDBACK =
  /^(features\/(feedback|reviews)\/actions\.ts$|server\/review-help\/|server\/(services|repos)\/(feedback|feedback-inbox|review-help[\w-]*)\.ts$|server\/jobs\/feedback-alert-job\.ts$|server\/integrations\/ai\/draft-writer\.ts$)/;

/**
 * The reward side's data paths by name: points, gold, offers, claims, prizes, referrals, suggestions, the game
 * (its bonus-gold job too), happy hours, redeem attempts, the award engine. A module that writes a reward
 * table is on the reward side whatever its name (`rewardSide`), so a new payer can't hide behind a filename.
 */
const REWARD =
  /^(server\/(services|repos|jobs)\/(approvals|award-cap|scan-awards|redemptions|redeem-attempts|point-requests?|point-request-jobs|points-expiry(-job)?|wallet|referrals|suggestions(-job)?|game|game-reward|happy-hour[\w-]*|offers?|offer-[\w-]+|own-offers|private-offers|offers-feed[\w-]*)\.ts$|lib\/loyalty\/engine\.ts$|features\/(game|loyalty|offer-claims|offers|offers-feed|referrals|requests|rewards|suggestions)\/actions\.ts$)/;

function resolveImport(tree: Tree, from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? spec.slice(2)
    : spec.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(from), spec))
      : null;
  if (base === null) return null;
  return (
    [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((f) =>
      tree.has(f),
    ) ?? null
  );
}

/** A source's `export … from "…"` lines, read once per source: the seeded trees share nearly all of them. */
const reexportsOf = new Map<string, RegExpMatchArray[]>();
function reexports(source: string): RegExpMatchArray[] {
  let found = reexportsOf.get(source);
  if (!found) {
    found = [
      ...uncommented(source).matchAll(
        /^export\s+(?:\*(?:\s+as\s+\w+)?|\{([^}]*)\})\s*from\s*"([^"]+)"/gm,
      ),
    ];
    reexportsOf.set(source, found);
  }
  return found;
}

/**
 * The value imports of `file` with the modules they really come from: a name taken through a file that only passes it
 * on (`export { x } from "…"`, `export * from "…"`) is listed at its source too, so a barrel can't hide a crossing.
 */
function imports(tree: Tree, file: string): { target: string; names: string[] }[] {
  const out = directImports(tree, file);
  const seen = new Set(out.map((i) => `${i.target}|${i.names.join()}`));
  for (const { target, names } of out) {
    for (const [, list, spec = ""] of reexports(tree.get(target) ?? "")) {
      const source = resolveImport(tree, target, spec);
      if (!source) continue;
      const whole = names.some((n) => n === "import()" || n.startsWith("* as "));
      const passed = (list ?? "")
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n && !n.startsWith("type "))
        .map((n) => n.split(/\s+as\s+/));
      const code = tree.get(source) ?? "";
      // Every word between an `export` and the next `;`, `=` or `(`: the names a declaration or a list gives away.
      const exported = new Set(
        [...code.matchAll(/\bexport\b[^;=(]*/g)].flatMap(([words]) => words.split(/\W+/)),
      );
      const through =
        list === undefined
          ? names.filter(
              (n) => whole || exported.has(n.replace(/\W/g, "")) || /^export\s+\*/m.test(code),
            )
          : passed
              .filter(([from = "", as]) => whole || names.includes(as ?? from))
              .map(([from = ""]) => from);
      const key = `${source}|${through.join()}`;
      if (through.length === 0 || seen.has(key) || source.startsWith("server/db/schema")) continue;
      seen.add(key);
      out.push({ target: source, names: through }); // followed in turn by this same loop
    }
  }
  return out;
}

/** The value imports `file` itself writes (not `import type`), and what it re-exports, resolved, with their names. */
function directImports(tree: Tree, file: string): { target: string; names: string[] }[] {
  const code = tree.get(file) ?? "";
  const out: { target: string; names: string[] }[] = [];
  for (const [, clause = "", spec = ""] of code.matchAll(
    /^import\s+(?!type\b)([\s\S]*?)\s+from\s*"([^"]+)";?$/gm,
  )) {
    const target = resolveImport(tree, file, spec);
    if (!target) continue;
    const names = [...(clause.match(/\{([\s\S]*)\}/)?.[1] ?? "").split(",")]
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith("type "))
      .map((n) => n.split(/\s+as\s+/)[0] ?? n);
    const bare = clause
      .replace(/\{[\s\S]*\}/, "")
      .replace(/,/g, "")
      .trim();
    out.push({ target, names: bare ? [bare, ...names] : names });
  }
  for (const [, list, spec = ""] of reexports(code)) {
    const target = resolveImport(tree, file, spec);
    const names = (list ?? "* as all")
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith("type "))
      .map((n) => (list === undefined ? n : (n.split(/\s+as\s+/)[0] ?? n)));
    if (target && names.length > 0) out.push({ target, names });
  }
  for (const [, spec = ""] of code.matchAll(/import\(\s*"([^"]+)"\s*\)/g)) {
    const target = resolveImport(tree, file, spec);
    if (target) out.push({ target, names: ["import()"] });
  }
  return out;
}

const REWARD_TABLE_OBJECTS =
  /\.(insert|update|delete)\(\s*(ledgerEntries|offerClaims|offers|privateOffers|privateOfferTargets|pointRequests|redemptionCodes|referrals|referralCodes|gameSessions|gameProfiles|savedOffers|offerNotices)\b/;
const FEEDBACK_TABLE_OBJECTS = /\b(feedback|feedbackReplies)\b/;

const RATING = /\b(stars|ratings?)\b/i;
const uncommented = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\/|\/\/.*|\{\/\*[\s\S]*?\*\/\}/g, "");

/** Pages and route handlers in `src/app` that name a star rating. */
export function appRatingReaders(tree: Tree): string[] {
  return [...tree]
    .filter(([f, source]) => f.startsWith("app/") && RATING.test(uncommented(source)))
    .map(([f]) => f)
    .sort();
}

const REWARD_TABLES =
  "ledger_entries|offer_claims|offers|private_offers|private_offer_targets|point_requests|redemption_codes|referrals|referral_codes|game_sessions|game_profiles|saved_offers|offer_notices";
const WRITES_REWARD = new RegExp(
  String.raw`\b(insert\s+into|update|delete\s+from)\s+(public\.)?"?(${REWARD_TABLES})"?\b`,
  "i",
);
/** A read of feedback rows or of a rating; erasure's `UPDATE feedback` / `DELETE FROM feedback` are writes. */
const READS_FEEDBACK =
  /(?<!delete\s{1,9})\b(from|join)\s+(public\.)?"?(feedback|feedback_replies)"?\b|\b(stars|rating)\b/i;

/** Raw SQL in TypeScript (a `sql` template) naming the feedback tables. */
const SQL_READS_FEEDBACK = /\b(from|join)\s+(public\.)?"?(feedback|feedback_replies)"?\b/i;

/** A module writes a reward table: through its Drizzle table object or in raw SQL. */
const writesReward = (source: string): boolean =>
  REWARD_TABLE_OBJECTS.test(source) || WRITES_REWARD.test(source);

/** Reward side: named in `REWARD`, or (not being feedback code) it writes a reward table. */
export const rewardSide = (tree: Tree, file: string): boolean =>
  REWARD.test(file) || (!FEEDBACK.test(file) && writesReward(uncommented(tree.get(file) ?? "")));

/**
 * Every place the two sides meet, as "file → target: name": a value imported across (in either
 * direction), a reward table written by feedback code (Drizzle or raw SQL), the feedback table named
 * by reward code (its schema object, or in raw SQL).
 */
export function crossings(tree: Tree): string[] {
  const out: string[] = [];
  for (const file of [...tree.keys()].sort()) {
    const reward = rewardSide(tree, file);
    const feedback = FEEDBACK.test(file);
    if (!reward && !feedback) continue;
    const source = uncommented(tree.get(file) ?? "");
    for (const { target, names } of imports(tree, file)) {
      const across = reward ? FEEDBACK.test(target) : rewardSide(tree, target);
      if (across) for (const n of names) out.push(`${file} → ${target}: ${n}`);
      if (reward && target.startsWith("server/db/schema"))
        for (const n of names.filter((x) => FEEDBACK_TABLE_OBJECTS.test(x)))
          out.push(`${file} → ${target}: ${n}`);
    }
    if (feedback && writesReward(source)) out.push(`${file} writes a reward table`);
    if (reward && SQL_READS_FEEDBACK.test(source)) out.push(`${file} reads feedback in SQL`);
  }
  return out;
}

/** "file: function" for each SQL function (dollar-quoted body) that reads feedback or a rating and writes a reward table. */
export function sqlCrossings(migrations: Tree): string[] {
  const out: string[] = [];
  for (const [file, sql] of migrations) {
    const body = sql.replace(/--.*$/gm, "");
    for (const m of body.matchAll(/(\$\w*\$)([\s\S]*?)\1/g)) {
      const fn = m[2] ?? "";
      if (!READS_FEEDBACK.test(fn) || !WRITES_REWARD.test(fn)) continue;
      const name = [...body.slice(0, m.index).matchAll(/\bFUNCTION\s+([\w."]+)/gi)].at(-1)?.[1];
      out.push(`${file}: ${name ?? "(anonymous block)"}`);
    }
  }
  return out;
}

function migrationTree(): Tree {
  return new Map(
    readdirSync(DRIZZLE)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => [f, readFileSync(join(DRIZZLE, f), "utf8")] as const),
  );
}

describe("[P5-06] review-incentive static test (COMPLIANCE §1)", () => {
  const tree = sourceTree();

  it("[P5-06] the checks find a seeded violation (red first)", () => {
    const seeded = new Map(tree);
    seeded.set(
      "server/services/offers.ts",
      `${tree.get("server/services/offers.ts") ?? ""}\nimport { readOwnFeedback } from "@/server/repos/feedback";`,
    );
    expect(crossings(seeded)).toContain(
      "server/services/offers.ts → server/repos/feedback.ts: readOwnFeedback",
    );

    // The same reader passed on by a neutral file, by name, renamed and as a whole; and by the reward file itself.
    for (const [barrel, name] of [
      ['export { readOwnFeedback } from "@/server/repos/feedback";', "readOwnFeedback"],
      ['export { readOwnFeedback as mine } from "@/server/repos/feedback";', "mine"],
      ['export * from "@/server/repos/feedback";', "readOwnFeedback"],
    ] as const) {
      const passed = new Map(tree);
      passed.set("lib/neutral.ts", barrel);
      passed.set(
        "server/services/offers.ts",
        `${tree.get("server/services/offers.ts") ?? ""}\nimport { ${name} } from "@/lib/neutral";`,
      );
      expect(crossings(passed), barrel).toContain(
        "server/services/offers.ts → server/repos/feedback.ts: readOwnFeedback",
      );
    }
    const own = new Map(tree);
    own.set(
      "server/services/offers.ts",
      `${tree.get("server/services/offers.ts") ?? ""}\nexport { readOwnFeedback } from "@/server/repos/feedback";`,
    );
    expect(crossings(own)).toContain(
      "server/services/offers.ts → server/repos/feedback.ts: readOwnFeedback",
    );

    const reverse = new Map(tree);
    reverse.set(
      "features/reviews/actions.ts",
      `import { claimOffer } from "../../server/services/offer-claims";`,
    );
    expect(crossings(reverse)).toContain(
      "features/reviews/actions.ts → server/services/offer-claims.ts: claimOffer",
    );

    const writer = new Map(tree);
    writer.set(
      "server/services/feedback.ts",
      `${tree.get("server/services/feedback.ts") ?? ""}\nawait tx.insert(ledgerEntries).values(row);`,
    );
    expect(crossings(writer)).toContain("server/services/feedback.ts writes a reward table");

    const table = new Map(tree);
    table.set(
      "server/repos/offers.ts",
      `import { feedback } from "@/server/db/schema/feedback";\n${tree.get("server/repos/offers.ts") ?? ""}`,
    );
    expect(crossings(table)).toContain(
      "server/repos/offers.ts → server/db/schema/feedback.ts: feedback",
    );

    // Raw SQL (P5-B close review): a reward module reading feedback in a `sql` template, a module that pays
    // gold under another name (the bonus-gold job), a module named nowhere that writes the ledger and imports
    // a feedback reader, and feedback code writing a reward table in raw SQL.
    const rawRead = new Map(tree);
    rawRead.set(
      "server/repos/offers.ts",
      `${tree.get("server/repos/offers.ts") ?? ""}\nconst five = sql\`SELECT stars FROM feedback WHERE id = \${id}\`;`,
    );
    expect(crossings(rawRead)).toContain("server/repos/offers.ts reads feedback in SQL");
    const bonus = new Map(tree);
    bonus.set(
      "server/jobs/game-reward.ts",
      `import { readOwnFeedback } from "@/server/repos/feedback";\n${tree.get("server/jobs/game-reward.ts") ?? ""}`,
    );
    expect(crossings(bonus)).toContain(
      "server/jobs/game-reward.ts → server/repos/feedback.ts: readOwnFeedback",
    );
    const unnamed = new Map(tree);
    unnamed.set(
      "server/services/five-star-bonus.ts",
      `import { readOwnFeedback } from "@/server/repos/feedback";\nawait db.execute(sql\`INSERT INTO ledger_entries (shop_id) VALUES (\${shop})\`);`,
    );
    expect(crossings(unnamed)).toContain(
      "server/services/five-star-bonus.ts → server/repos/feedback.ts: readOwnFeedback",
    );
    const rawWrite = new Map(tree);
    rawWrite.set(
      "server/services/feedback.ts",
      `${tree.get("server/services/feedback.ts") ?? ""}\nawait tx.execute(sql\`UPDATE offer_claims SET status = 'won'\`);`,
    );
    expect(crossings(rawWrite)).toContain("server/services/feedback.ts writes a reward table");

    const page = new Map([
      ["app/(customer)/(pages)/offers/page.tsx", "if (feedback.stars === 5) unlock();"],
    ]);
    expect(appRatingReaders(page)).toEqual(["app/(customer)/(pages)/offers/page.tsx"]);
    expect(appRatingReaders(new Map([["app/x/page.tsx", "// stars in a comment only"]]))).toEqual(
      [],
    );

    const sql = new Map([
      [
        "9999_seeded.sql",
        "CREATE FUNCTION reward_five_stars() RETURNS trigger AS $$ BEGIN IF NEW.stars = 5 THEN INSERT INTO ledger_entries (shop_id) VALUES (NEW.shop_id); END IF; RETURN NEW; END $$ LANGUAGE plpgsql;",
      ],
    ]);
    expect(sqlCrossings(sql)).toEqual(["9999_seeded.sql: reward_five_stars"]);
  }, 30_000); // several passes over the whole source tree: 8 s on a loaded laptop (KI-407)

  it("[P5-06] the module groups match real files (a rename can't empty a check)", () => {
    const files = [...tree.keys()];
    for (const must of [
      "server/services/feedback.ts",
      "server/repos/feedback.ts",
      "server/services/review-help.ts",
      "features/reviews/actions.ts",
      "features/feedback/actions.ts",
    ])
      expect(FEEDBACK.test(must) && files.includes(must), must).toBe(true);
    for (const must of [
      "server/services/offer-claims.ts",
      "server/services/scan-awards.ts",
      "server/services/approvals.ts",
      "server/services/redemptions.ts",
      "server/services/game.ts",
      "server/services/referrals.ts",
      "server/services/private-offers.ts",
      "server/repos/wallet.ts",
      "server/jobs/game-reward.ts",
      "server/services/happy-hour-notices.ts",
      "server/services/redeem-attempts.ts",
      "lib/loyalty/engine.ts",
      "features/offer-claims/actions.ts",
      "features/game/actions.ts",
    ])
      expect(REWARD.test(must) && files.includes(must), must).toBe(true);
    expect(files.filter((f) => REWARD.test(f)).length).toBeGreaterThan(30);
    expect(files.filter((f) => FEEDBACK.test(f)).length).toBeGreaterThan(8);
  });

  it("[P5-06] reward and feedback code meet only at named reads; feedback code writes no reward table", () => {
    // Each crossing is a read or a constant, never an award, a claim or a ledger write; a new one fails
    // here until it is checked and named.
    expect(crossings(tree)).toEqual([
      "server/db/demo-engagement.ts → server/db/schema/index.ts: feedback", // demo seed: writes sample feedback beside sample rewards, links none
      "server/db/demo-engagement.ts → server/db/schema/index.ts: feedbackReplies", // the same seed's sample replies
      "server/jobs/feedback-alert-job.ts → server/repos/point-requests.ts: activeTeamIds", // who gets the low-rating alert (read)
      "server/repos/feedback-inbox.ts → server/repos/point-requests.ts: memberCards", // the inbox's member names (read)
      "server/repos/marketing.ts reads feedback in SQL", // a private offer to a member with feedback in 14 days is flagged for moderation (row 1-05); the send never depends on it
      "server/repos/retention.ts reads feedback in SQL", // `DELETE FROM feedback USING (SELECT id FROM feedback …)`: the 24-month retention sweep
      "server/services/feedback.ts → server/repos/point-requests.ts: lockOwnMembershipForRequest", // row lock + shop status read, no write
      "server/services/feedback.ts → server/services/point-requests.ts: TAKES_REQUESTS", // shop statuses that accept requests (constant)
      "server/services/review-help.ts → server/services/point-requests.ts: TAKES_REQUESTS", // the same constant
    ]);
  });

  it("[P5-06] in src/app only the shop's Feedback inbox and the test-only route name a rating", () => {
    expect(appRatingReaders(tree)).toEqual([
      "app/(shop)/(pages)/dashboard/feedback/page.tsx", // the inbox's "N stars" filter (P3-03 guard covers its imports)
      "app/api/test/[action]/route.ts", // APP_ENV=test only: seeds feedback rows for E2E
    ]);
  });

  it("[P5-06] no SQL function reads feedback or a rating and writes a reward table (erasure aside)", () => {
    const migrations = migrationTree();
    expect(migrations.size).toBeGreaterThan(100);
    // UK GDPR erasure (P3-01, P2-C): it reads which feedback replies to wipe and voids the person's
    // unused redemption codes; it reads no rating and gives nothing. Each version of it is listed.
    expect(sqlCrossings(migrations)).toEqual([
      "0084_p3_03_feedback_replies.sql: public.customer_erase",
      "0093_p2_c_close_erasure_admin_invites.sql: public.customer_erase",
      "0120_p2_c_erasure_whole_address.sql: public.customer_erase",
      "0153_p5_14_staff_reenrol.sql: public.customer_erase",
      "0159_p5_14_password_resets.sql: public.customer_erase",
    ]);
  });
});
