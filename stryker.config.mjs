// @ts-check
/**
 * Mutation testing (TESTING §2) for money/rules modules. Add each rules module here as it is built:
 * loyalty engine, plan state machine, offers/Daily Drop limits, announcement caps, referral rules,
 * fraud rules, game score validation. Target ≥ 80%; surviving mutants get a test or a written reason.
 * Run: `pnpm test:mutation` (phase end, for modules touched in the phase).
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
const config = {
  testRunner: "vitest",
  vitest: { configFile: "vitest.config.mts", related: true },
  plugins: ["@stryker-mutator/vitest-runner"],
  mutate: [
    "src/server/authz/policies.ts",
    "src/lib/return-to.ts",
    "src/lib/codes.ts",
    "src/lib/loyalty/engine.ts",
    // P1 (P1-18 AC4): redemption rules and the integrity replay. Not programme.ts: mostly template constants,
    // whose ~280 static mutants re-run every test each (a ~6 h run); its rules are pinned by programme.test.ts.
    "src/lib/loyalty/redeem.ts",
    "src/lib/loyalty/replay.ts",
    // P2 (P2-16 step G): plan state machine, billing rules (invoice numbering, VAT split, date windows), credit
    // notes, the admin console's shop/customer rules, retention, DSAR and the admin team's role rules.
    "src/lib/plan-state.ts",
    "src/lib/billing.ts",
    "src/lib/credit-notes.ts",
    "src/lib/shop-admin.ts",
    "src/lib/customer-admin.ts",
    "src/lib/retention.ts",
    "src/lib/dsar.ts",
    "src/lib/admin-team.ts",
    // P3 (P3-14 step G, criterion 5): offers and Daily Drop limits, claim limits, announcement caps, referral rules,
    // the happy-hour multiplier and push quiet hours. The cross-shop push cap is SQL (`repos/push-dispatch.ts`),
    // held by its integration tests.
    "src/lib/offers/rules.ts",
    "src/lib/offers/claims.ts",
    "src/lib/announcements.ts",
    "src/lib/referrals.ts",
    "src/lib/loyalty/happy-hour.ts",
    "src/lib/push-schedule.ts",
    // P4 (P4-10 step E, criterion 4): fraud rules (thresholds, severity, rule 10's distance, flag resolution
    // transitions), game score validation (replay, plausibility), the prohibited-keyword matcher and its
    // normaliser, and the listing and reveal limits. The SQL halves (definers' counts) are held by integration tests.
    "src/lib/fraud/rules.ts",
    "src/lib/fraud/severity.ts",
    "src/lib/fraud/distance.ts",
    "src/lib/fraud/flags.ts",
    "src/lib/game/replay.ts",
    "src/lib/game/plausibility.ts",
    "src/lib/moderation/matcher.ts",
    "src/lib/moderation/normalise.ts",
    "src/lib/marketplace/listing.ts",
    "src/lib/marketplace/reveal.ts",
  ],
  coverageAnalysis: "perTest",
  // The first (dry) run executes every related test once, integration suites included (they need services up and
  // the .env.local values, e.g. S3_PRIVATE_BUCKET, KI-98): the P3 rules modules' related tests took longer than
  // Stryker's 5-minute default (P3-14 step G, 8 Dec). Set explicitly.
  dryRunTimeoutMinutes: 30,
  // Static mutants (module-level constants: message tables, limits) re-run every related test, integration
  // included: 185 of 637 took 96% of a ~16 h run (P1-18, DECISIONS 27 Nov). They are reported as ignored, not
  // dropped; the constants they touch are pinned by the rules' unit tests.
  ignoreStatic: true,
  thresholds: { high: 90, low: 80, break: 80 },
  reporters: ["clear-text", "progress", "html"],
  htmlReporter: { fileName: ".artifacts/mutation/index.html" },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
  concurrency: 4,
};
export default config;
