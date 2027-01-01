import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";
import moz from "./scripts/eslint-rules/no-server-in-client.mjs";

/** A hex colour (#rgb, #rgba, #rrggbb, #rrggbbaa) anywhere in a string, but not an HTML entity like &#123;. */
const HEX_COLOUR = "(^|[^&\\w])#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])";
const hexMessage =
  "Hard-coded hex colour: use a design token (var(--…) or a Tailwind token class from tokens.css).";
/** UK time has one home (ENGINEERING §8, P1-A CR-M1): src/lib/time.ts names the zone; everything else imports it. */
const londonMessage =
  'Use LONDON_TZ / londonDate / londonWall from "@/lib/time" instead of naming the zone.';
const londonRules = [
  { selector: "Literal[value=/Europe\\u002FLondon/]", message: londonMessage },
  { selector: "TemplateElement[value.raw=/Europe\\u002FLondon/]", message: londonMessage },
];

const hexRules = [
  { selector: `Literal[value=/${HEX_COLOUR}/]`, message: hexMessage },
  { selector: `TemplateElement[value.raw=/${HEX_COLOUR}/]`, message: hexMessage },
  { selector: `JSXText[value=/${HEX_COLOUR}/]`, message: hexMessage },
];

/**
 * Scoped data access (P0-03, SECURITY §3). Only repositories (and DB/auth infrastructure) may import the DB
 * client; only src/server/authz may mint scopes; nobody may forge one with a cast.
 */
const SCOPE_TYPE = "/^(Customer|Shop|Admin|System|Public|Auth|Tenant)?Scope$/";
const scopeTypeCastRules = ["TSAsExpression", "TSTypeAssertion"].map((node) => ({
  selector: `${node}[typeAnnotation.typeName.name=${SCOPE_TYPE}]`,
  message:
    "Scopes come from requireCustomer/requireShopRole/requireAdminRole or systemScope(), never a cast.",
}));
/** Weekly email one-click unsubscribe: a verified token comes only from verifyUnsubscribeToken (its own file casts). */
const verifiedCastRules = ["TSAsExpression", "TSTypeAssertion"].map((node) => ({
  selector: `${node}[typeAnnotation.typeName.name=VerifiedUnsubscribe]`,
  message:
    "A VerifiedUnsubscribe comes only from verifyUnsubscribeToken() (src/server/security/unsubscribe-token.ts), never a cast.",
}));
/**
 * P3-D close (security review LOW 4): the scope import rules match the `@/server/authz/scope` specifier, so a
 * dynamic import() of the module would slip past them. Nothing loads it lazily; refuse it.
 */
const dynamicScopeImportRules = [
  {
    // Any spelling TypeScript resolves: `.js`/`.ts` suffix, trailing slash (security re-review F-1).
    selector: "ImportExpression[source.value=/authz\\/scope(\\.[cm]?[jt]sx?)?\\/?$/]",
    message:
      "No dynamic import of the scope module: import it statically as @/server/authz/scope so the scope import rules apply.",
  },
  {
    // P4-10 D1 (design check HIGH 1): the same for the demo market seed and its autoplayer.
    selector:
      "ImportExpression[source.value=/demo-(market|game-plays|photos)(\\.[cm]?[jt]sx?)?\\/?$/]",
    message:
      "No dynamic import of the demo market modules: import them statically by their alias so their import rules apply.",
  },
  {
    // The two selectors above read a string; `import(`…`)` and `import("a" + b)` carry none (D1 security review LOW 5).
    // A plain variable still passes: two tests import each file of a list.
    selector:
      "ImportExpression > :matches(TemplateLiteral, BinaryExpression, ConditionalExpression, LogicalExpression, TSAsExpression).source",
    message:
      'Write the module of a dynamic import as a plain string ("…"), so the dynamic import rules can read it.',
  },
];
const scopeCastRules = [...scopeTypeCastRules, ...verifiedCastRules, ...dynamicScopeImportRules];
// P0-19: lockout, challenge and attempt counting run in the auth hooks only for HTTP requests (ctx.request). A server-side
// call to a credential endpoint would skip them silently, so it is an error outside the test-only seeding code.
const authApiRules = [
  {
    selector:
      "CallExpression[callee.object.property.name=api][callee.property.name=/^(signInEmail|signInMagicLink|verifyTOTP|verifyBackupCode|verifyPasskeyAuthentication|magicLinkVerify)$/]",
    message:
      "Credential endpoints go through HTTP (auth.handler), where the lockout and limits run; never auth.api.* on the server.",
  },
];
const dbClientRule = {
  name: "@/server/db/client",
  importNames: ["dbAs"],
  message:
    "Data access goes through src/server/repos (withScope/transaction in repos/_base.ts), so every query carries a scope and its RLS settings.",
};
/**
 * The owner connection and the test hooks' worker transaction on it (P4-C close, P4-09 security review L4): both
 * bypass the request walls, so test fixtures (src/server/testing) and tests only. Every block that lists this rule
 * gets both entries (`restrictImportsExcept` flattens).
 */
const testOwnerRule = [
  {
    name: "@/server/db/client",
    importNames: ["testOwnerDb"],
    message: "testOwnerDb() bypasses RLS: test fixtures (src/server/testing) and tests only.",
  },
  {
    name: "@/server/repos/_base",
    importNames: ["testWorkerTransaction"],
    message:
      "testWorkerTransaction() runs on the owner connection: test hooks (src/server/testing) and tests only.",
  },
];
const mintRule = {
  name: "@/server/authz/scope",
  importNames: ["mintCustomerScope", "mintShopScope", "mintAdminScope"],
  message:
    "Only src/server/authz mints scopes (via require*). Use requireCustomer/requireShopRole/requireAdminRole.",
};
/**
 * C-12 (SEC-M4): systemScope runs as moz_worker (BYPASSRLS). Allowed only where cross-tenant work belongs:
 * src/server/jobs/** and src/worker/** (relay, sweeps, DLQ), scripts/** (CLI), and these files, each with why:
 *   - src/server/auth/lockout-email.ts: job handler; reads the locked account's address at send time.
 */
const systemScopeMessage =
  "systemScope (BYPASSRLS, worker only) is allowed in src/server/jobs, src/worker, scripts and the eslint.config.mjs allowlist. Requests use require*(); public reads use publicScope().";
/** The scope module and the `@/server/authz` barrel that re-exports it (security re-review F-2). */
const systemScopeRule = ["@/server/authz/scope", "@/server/authz"].map((name) => ({
  name,
  importNames: ["systemScope"],
  message: systemScopeMessage,
}));
/** The identity layer's scope (moz_auth). Allowed in src/server/auth, principal.ts and the test-only API. */
const authScopeRule = {
  name: "@/server/authz/scope",
  importNames: ["authScope"],
  message: "authScope belongs to the identity layer (src/server/auth).",
};
/**
 * P1-02: the `@/components/ui` barrel re-exports every primitive, "use client" ones included, so one import
 * through it put the whole kit (toasts, sheets, tables…) in the browser bundle of every page (Lighthouse: +23 KB
 * gzip on the shop landing). Import the file instead. Tests may use the barrel (gallery-list.test.ts).
 */
const uiBarrelRule = {
  name: "@/components/ui",
  message:
    'Import the primitive\'s own file (e.g. "@/components/ui/Button"): the barrel pulls every client primitive into the bundle (P1-02).',
};
/**
 * P1-12: pdfkit renders receipts (and, P2-06, the QR & NFC kit: kit-pdf.ts) in the worker only (src/server/jobs/receipt-pdf.ts, loaded lazily by the job
 * handler). Restricted in every block below, so no web code can pull the renderer into a bundle.
 */
const pdfkitRule = {
  name: "pdfkit",
  message:
    "pdfkit is worker-only: render PDFs in src/server/jobs/receipt-pdf.ts, kit-pdf.ts or invoice-pdf.ts (a job), never in web code (P1-12, P2-06, P2-09).",
};
/**
 * P1-12, P4-08 C-102 (COMPLIANCE §2.8, DPIA risk F2): device signals serve fraud and security only. Imported by the
 * fraud rule jobs (src/server/jobs/fraud-*.ts), the sign-in hook (src/server/auth/auth.ts) and the two in-shop capture
 * services (approvals, point-requests), and nothing else (static twin: src/server/auth/device-signal-imports.test.ts).
 */
const deviceSignalRule = {
  name: "@/server/auth/device-signal",
  message:
    "Device signals are for fraud rules only (COMPLIANCE §2.8): src/server/jobs/fraud-*.ts, the sign-in hook and the approvals / point-requests capture (P1-12, P4-08).",
};
/**
 * P2-11 (static check): email HTML is built only by the template registry in src/server/emails, and only its
 * sender (send.ts: email budget, then the providers) reaches the provider module. Everything else sends with
 * `sendTemplate(id, to, props)`. Tests and `pnpm test:live` (tests/) may use the providers directly.
 */
const reactEmailRules = ["@react-email/components", "@react-email/render"].map((name) => ({
  name,
  message:
    "Email HTML lives only in the template registry (src/server/emails, P2-11): add a template there and send it with sendTemplate().",
}));
const emailProviderRule = {
  name: "@/server/integrations/email",
  message:
    "Send email with sendTemplate() from src/server/emails/send.ts: the registry and the email budget apply (P2-11).",
};
/**
 * Weekly email one-click unsubscribe (plan weekly-unsubscribe §5): the token-to-owner scope is minted only by the one
 * service that verifies the token, re-checks the account and the live owner row, and writes one column.
 */
const unsubscribeScopeRule = {
  name: "@/server/authz/scope",
  importNames: ["ownerScopeForUnsubscribe"],
  message:
    "ownerScopeForUnsubscribe is only for src/server/services/weekly-unsubscribe.ts (the one-click unsubscribe service).",
};
/**
 * P3-12 / P3-D close (security review S1): the weekly owner email job reads KPIs as the owner; the owner scope it mints is
 * a mint in all but name, so only that job may import it (and it throws without a real system scope).
 */
const ownerScopeForJobRule = {
  name: "@/server/authz/scope",
  importNames: ["ownerScopeForJob"],
  message:
    "ownerScopeForJob is only for src/server/services/weekly-owner-email-job.ts (the weekly owner email's KPI read).",
};
const demoSeedScopeRule = {
  name: "@/server/authz/scope",
  importNames: ["ownerScopeForDemoSeed"],
  message:
    "ownerScopeForDemoSeed is only for src/server/db/demo-engagement.ts (the demo seed's Brew & Bloom offers, P3-14 B2).",
};
/** Restricted in every block below; each is lifted only for the files named in its own block. */
/**
 * P4-10 D1 (security design check HIGH 1): the market seed acts as demo people and the demo moderator, so its mints,
 * the seed module and its autoplayer are each imported by one module only (tests aside), always by their alias.
 */
const demoMarketScopeRule = {
  name: "@/server/authz/scope",
  importNames: ["customerScopeForDemoSeed", "moderatorScopeForDemoSeed"],
  message:
    "customerScopeForDemoSeed and moderatorScopeForDemoSeed are only for src/server/db/demo-market.ts (the demo market seed, P4-10 D1).",
};
const demoMarketModuleRule = {
  name: "@/server/db/demo-market",
  message: "The demo market seed is run only by src/server/db/demo-seed.ts (P4-10 D1).",
};
const demoGamePlaysRule = {
  name: "@/server/db/demo-game-plays",
  message:
    "The demo game autoplayer is only for src/server/db/demo-market.ts and test support (P4-10 D1).",
};
/** P4-10 D2 security review MEDIUM 1: the listing photo upload and the reset's file removal, demo seed only. */
const demoPhotosRule = {
  name: "@/server/db/demo-photos",
  message:
    "The demo listing photos module is only for src/server/db/demo-seed.ts and src/server/db/demo-market.ts (P4-10 D2).",
};
const OPT_IN_RULES = [
  pdfkitRule,
  deviceSignalRule,
  ...reactEmailRules,
  emailProviderRule,
  unsubscribeScopeRule,
  ownerScopeForJobRule,
  demoSeedScopeRule,
  demoMarketScopeRule,
  demoMarketModuleRule,
  demoGamePlaysRule,
  demoPhotosRule,
];
/**
 * P3-D close (security review LOW 4): every rule above names `@/server/authz/scope`; a relative path to the same
 * module (`../authz/scope`, `@/server/authz/scope.js`) would dodge them all. Outside src/server/authz (its own `./scope`
 * stays allowed), the scope module is imported only by its exact alias.
 */
const relativeScopePattern = {
  // Every spelling but the exact alias: relative paths, `.js`/`.ts` suffixes, `authz/../authz/scope` (re-review F-1).
  regex: "^(?!@/server/authz/scope$).*authz/scope(?:\\.[cm]?[jt]sx?)?/?$",
  message:
    "Import the scope module as @/server/authz/scope (not a relative path), so the scope import rules apply.",
};
/** P4-10 D1: the demo market modules only by their alias, so the rules above apply. */
const demoModulePattern = {
  regex:
    "^(?!@/server/db/demo-(?:market|game-plays|photos)$).*demo-(?:market|game-plays|photos)(?:\\.[cm]?[jt]sx?)?/?$",
  message:
    "Import the demo market modules as @/server/db/demo-market / @/server/db/demo-game-plays / @/server/db/demo-photos (not a relative path), so their import rules apply.",
};
/**
 * P2-B close code review L1: the email rules above name two packages and one alias. Any other `@react-email/*` package or
 * deep path, and any other spelling of the provider module, is refused everywhere.
 */
const reactEmailPattern = {
  regex: "^@react-email/(?!(?:components|render)$)",
  message:
    "Only @react-email/components and @react-email/render are used, and only in the template registry (src/server/emails, P2-11).",
};
const emailProviderPattern = {
  regex: "^(?!@/server/integrations/email$).*integrations/email(?:/index)?(?:\\.[cm]?[jt]sx?)?/?$",
  message:
    "Import the email provider module as @/server/integrations/email (not a relative path), so its import rule applies.",
};
const restrictImportsExcept = (allowed, ...paths) => {
  const lifted = [allowed].flat().filter(Boolean);
  return {
    "no-restricted-imports": [
      "error",
      {
        paths: [...paths.flat(), ...OPT_IN_RULES.filter((rule) => !lifted.includes(rule))],
        patterns: [
          relativeScopePattern,
          demoModulePattern,
          reactEmailPattern,
          emailProviderPattern,
        ],
      },
    ],
  };
};
const restrictImports = (...paths) => restrictImportsExcept(null, ...paths);
/** The same restrictions without pdfkit, for the one renderer module. */
const restrictImportsAllowPdf = (...paths) => restrictImportsExcept(pdfkitRule, ...paths);

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    plugins: { moz },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "react/no-danger": "error",
      "no-console": ["warn", { allow: ["warn", "error"] }],
      "moz/no-server-in-client": "error",
      "import/order": [
        "error",
        {
          groups: ["builtin", "external", "internal", ["parent", "sibling", "index"], "type"],
          pathGroups: [{ pattern: "@/**", group: "internal" }],
          pathGroupsExcludedImportTypes: ["builtin"],
          alphabetize: { order: "asc", caseInsensitive: true },
        },
      ],
    },
  },
  // ENGINEERING §2: strict, type-aware rules for all TypeScript.
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      // Off: async interface implementations (fakes, probes) legitimately return a Promise without awaiting.
      "@typescript-eslint/require-await": "off",
    },
  },
  // ENGINEERING §3: server modules are unreachable from client bundles.
  {
    files: ["src/server/**/*.ts"],
    ignores: [
      "**/*.test.ts",
      "src/server/db/schema/**",
      "src/server/db/migrate.ts",
      "src/server/db/reset.ts",
    ],
    rules: { "moz/require-server-only": "error" },
  },
  // C-34: admin-scoped DB access goes through adminRead, or says why it is not a cross-shop read.
  {
    files: ["src/server/**/*.ts"],
    ignores: ["**/*.test.ts", "src/server/repos/_base.ts"],
    rules: { "moz/admin-read": "error" },
  },
  // Tests may use `!` (ENGINEERING §2) and don't export public APIs.
  {
    files: ["**/*.test.{ts,tsx}", "**/*.spec.ts", "tests/**/*.ts", "scripts/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
    },
  },
  // Scoped data access (later blocks override earlier ones for the same files; see the rules above).
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      ...restrictImports(
        dbClientRule,
        testOwnerRule,
        mintRule,
        systemScopeRule,
        authScopeRule,
        uiBarrelRule,
      ),
      "no-restricted-syntax": ["error", ...londonRules, ...scopeCastRules, ...authApiRules],
    },
  },
  // P4-08 (C-102): the approver's and the customer's in-shop device signal (COMPLIANCE §2.8).
  {
    files: ["src/server/services/approvals.ts", "src/server/services/point-requests.ts"],
    rules: restrictImportsExcept(
      deviceSignalRule,
      dbClientRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
      uiBarrelRule,
    ),
  },
  // The one-click unsubscribe service is the only user of ownerScopeForUnsubscribe.
  {
    files: ["src/server/services/weekly-unsubscribe.ts"],
    rules: restrictImportsExcept(
      unsubscribeScopeRule,
      dbClientRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
      uiBarrelRule,
    ),
  },
  // The weekly owner email job is the only user of ownerScopeForJob (security review S1).
  {
    files: ["src/server/services/weekly-owner-email-job.ts"],
    rules: restrictImportsExcept(
      ownerScopeForJobRule,
      dbClientRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
      uiBarrelRule,
    ),
  },
  // The token module brands what it verified (the one VerifiedUnsubscribe cast).
  {
    files: ["src/server/security/unsubscribe-token.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...londonRules,
        ...scopeTypeCastRules,
        ...dynamicScopeImportRules,
        ...authApiRules,
      ],
    },
  },
  // The one module allowed to name the zone.
  {
    files: ["src/lib/time.ts"],
    rules: { "no-restricted-syntax": ["error", ...scopeCastRules, ...authApiRules] },
  },
  {
    files: ["src/server/repos/**/*.ts", "src/server/db/**/*.ts"],
    rules: restrictImports(testOwnerRule, mintRule, systemScopeRule, authScopeRule),
  },
  // The demo seed publishes Brew & Bloom's offers as its demo owner here only (P3-14 B2, security design check item 3).
  {
    files: ["src/server/db/demo-engagement.ts"],
    rules: restrictImportsExcept(
      demoSeedScopeRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
    ),
  },
  // P4-10 D1: the market seed acts as demo people and the demo moderator here only, and only it plays the board's games.
  {
    files: ["src/server/db/demo-market.ts"],
    rules: restrictImportsExcept(
      [demoMarketScopeRule, demoGamePlaysRule, demoPhotosRule],
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
    ),
  },
  // P4-10 D1: the autoplayer's own unit test.
  {
    files: ["src/server/db/demo-game-plays.test.ts"],
    rules: restrictImportsExcept(
      demoGamePlaysRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
    ),
  },
  // P4-10 D1: only the demo seed runs the market seed (D2: and removes the reset people's listing photo files).
  {
    files: ["src/server/db/demo-seed.ts"],
    rules: restrictImportsExcept(
      [demoMarketModuleRule, demoPhotosRule],
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
    ),
  },
  // Better Auth's adapter and audit writes use the moz_auth pool directly.
  {
    files: ["src/server/auth/**/*.ts"],
    rules: restrictImports(testOwnerRule, mintRule, systemScopeRule),
  },
  { files: ["src/server/auth/lockout-email.ts"], rules: restrictImports(testOwnerRule, mintRule) },
  // P4-08 (C-102): the sign-in hook records a device signal at session creation.
  {
    files: ["src/server/auth/auth.ts"],
    rules: restrictImportsExcept(deviceSignalRule, testOwnerRule, mintRule, systemScopeRule),
  },
  {
    files: ["src/server/authz/**/*.ts"],
    rules: restrictImports(dbClientRule, testOwnerRule, systemScopeRule, authScopeRule),
  },
  // principal.ts loads the caller's roles to decide (no scope exists yet): identity layer.
  {
    files: ["src/server/authz/principal.ts"],
    rules: restrictImports(dbClientRule, testOwnerRule, systemScopeRule),
  },
  {
    files: ["src/server/jobs/**/*.ts", "src/worker/**/*.ts"],
    rules: restrictImports(dbClientRule, testOwnerRule, mintRule, authScopeRule),
  },
  // The fraud rule jobs are the only users of the device signal (COMPLIANCE §2.8).
  {
    files: ["src/server/jobs/fraud-*.ts"],
    rules: restrictImportsExcept(
      deviceSignalRule,
      dbClientRule,
      testOwnerRule,
      mintRule,
      authScopeRule,
    ),
  },
  // The receipt, kit and invoice renderers are the only modules that import pdfkit (worker only).
  {
    files: [
      "src/server/jobs/receipt-pdf.ts",
      "src/server/jobs/kit-pdf.ts",
      "src/server/jobs/invoice-pdf.ts",
    ],
    rules: restrictImportsAllowPdf(dbClientRule, testOwnerRule, mintRule, authScopeRule),
  },
  // P2-11: the email templates may build email HTML; only the sender reaches the providers.
  {
    files: ["src/server/emails/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: restrictImportsExcept(
      reactEmailRules,
      dbClientRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
      uiBarrelRule,
    ),
  },
  {
    files: ["src/server/emails/send.ts"],
    rules: restrictImportsExcept(
      [...reactEmailRules, emailProviderRule],
      dbClientRule,
      testOwnerRule,
      mintRule,
      systemScopeRule,
      authScopeRule,
      uiBarrelRule,
    ),
  },
  // Test-only seeding API (404 unless APP_ENV=test): ends a test user's setup sessions.
  {
    files: ["src/app/api/test/**/*.ts"],
    rules: restrictImports(dbClientRule, testOwnerRule, mintRule, systemScopeRule),
  },
  // testing builds fixtures as the owner.
  { files: ["src/server/testing/**/*.ts"], rules: restrictImports() },
  // P3-14 B2 security review L2: CLI scripts (bundled to cli/*.mjs) are cross-tenant by design, so systemScope, dbAs and
  // the mints (the load seed's shop scopes) stay allowed; the opt-in rules (the owner scopes for the unsubscribe, the
  // weekly job and the demo seed, pdfkit, device signals, email HTML, the raw provider) and the owner DB still apply.
  {
    files: ["scripts/**/*.ts"],
    ignores: ["scripts/**/*.test.ts"],
    // No scope cast and no dynamic import of the scope module either (P3-14 L security review LOW-1).
    rules: {
      ...restrictImports(testOwnerRule),
      "no-restricted-syntax": ["error", ...scopeCastRules],
    },
  },
  // `pnpm email:preview` sends every template to Mailpit through the SMTP provider itself (local/test only, P2-11).
  {
    files: ["scripts/email-preview.ts"],
    rules: restrictImportsExcept(emailProviderRule, testOwnerRule),
  },
  { files: ["src/server/authz/scope.ts"], rules: { "no-restricted-syntax": "off" } },
  // Colours come from tokens only (DESIGN §3); tokens.css is CSS and checked separately.
  {
    files: ["src/components/**/*.{ts,tsx}", "src/app/**/*.{ts,tsx}", "src/features/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...hexRules,
        ...londonRules,
        ...scopeCastRules,
        ...authApiRules,
      ],
    },
  },
  // The APP_ENV=test seeding API enrols TOTP through auth.api on purpose (it is never served elsewhere).
  {
    files: ["src/app/api/test/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", ...hexRules, ...londonRules, ...scopeCastRules] },
  },
  globalIgnores([
    ".next/**",
    ".next-e2e/**",
    ".next-*/**", // analyzer and other one-off builds (`NEXT_DIST_DIR=.next-analyze next analyze`)
    ".stryker-tmp/**",
    ".artifacts/**", // screenshots, traces and QA output (git-ignored)
    "out/**",
    "build/**",
    "dist/**", // generated CLI bundles (pnpm bundle:cli)
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "next-env.d.ts",
    ".claude/**",
    "tests/load/**",
  ]),
]);

export default eslintConfig;
