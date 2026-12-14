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

/** The reward side's data paths: points, gold, offers, claims, prizes, referrals, suggestions, the game, the ledger. */
const REWARD =
  /^(server\/(services|repos|jobs)\/(approvals|award-cap|scan-awards|redemptions|point-requests?|point-request-jobs|points-expiry(-job)?|wallet|referrals|suggestions(-job)?|game|offers?|offer-[\w-]+|own-offers|private-offers|offers-feed[\w-]*)\.ts$|features\/(game|loyalty|offer-claims|offers|offers-feed|referrals|requests|rewards|suggestions)\/actions\.ts$)/;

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

/** The value imports of `file` (not `import type`), resolved, with the names they bring in. */
function imports(tree: Tree, file: string): { target: string; names: string[] }[] {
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
  for (const [, spec = ""] of code.matchAll(/import\(\s*"([^"]+)"\s*\)/g)) {
    const target = resolveImport(tree, file, spec);
    if (target) out.push({ target, names: ["import()"] });
  }
  return out;
}

const REWARD_TABLE_OBJECTS =
  /\.(insert|update|delete)\(\s*(ledgerEntries|offerClaims|offers|privateOffers|privateOfferTargets|pointRequests|redemptionCodes|referrals|referralCodes|gameSessions|gameProfiles|savedOffers|offerNotices)\b/;
const FEEDBACK_TABLE_OBJECTS = /\b(feedback|feedbackReplies)\b/;

/**
 * Every place the two sides meet, as "file → target: name": a value imported across (in either
 * direction), a reward table written by feedback code, the feedback table named by reward code.
 */
export function crossings(tree: Tree): string[] {
  const out: string[] = [];
  for (const file of [...tree.keys()].sort()) {
    const side = REWARD.test(file) ? REWARD : FEEDBACK.test(file) ? FEEDBACK : null;
    if (!side) continue;
    const other = side === REWARD ? FEEDBACK : REWARD;
    for (const { target, names } of imports(tree, file)) {
      if (other.test(target)) for (const n of names) out.push(`${file} → ${target}: ${n}`);
      if (side === REWARD && target.startsWith("server/db/schema"))
        for (const n of names.filter((x) => FEEDBACK_TABLE_OBJECTS.test(x)))
          out.push(`${file} → ${target}: ${n}`);
    }
    if (side === FEEDBACK && REWARD_TABLE_OBJECTS.test(tree.get(file) ?? ""))
      out.push(`${file} writes a reward table`);
  }
  return out;
}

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
  });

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
      "server/jobs/feedback-alert-job.ts → server/repos/point-requests.ts: activeTeamIds", // who gets the low-rating alert (read)
      "server/repos/feedback-inbox.ts → server/repos/point-requests.ts: memberCards", // the inbox's member names (read)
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
    ]);
  });
});
