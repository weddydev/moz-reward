import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * [P0-20] C-12: the scope import allowlists in eslint.config.mjs. Lints source text as if it lived at a real
 * path (existing files, so the type-aware config resolves them), and reads only no-restricted-imports results.
 */
const eslint = new ESLint({ cwd: process.cwd() });

async function restricted(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "no-restricted-imports")
    .map((m) => m.message);
}

const SYSTEM = `import { systemScope } from "@/server/authz/scope";\nexport const s = systemScope("a real reason here");\n`;
const AUTH = `import { authScope } from "@/server/authz/scope";\nexport const s = authScope("a real reason here");\n`;
const DB = `import { dbAs } from "@/server/db/client";\nexport const d = dbAs;\n`;
const OWNER = `import { testOwnerDb } from "@/server/db/client";\nexport const d = testOwnerDb;\n`;
const TEST_WORKER = `import { testWorkerTransaction } from "@/server/repos/_base";\nexport const t = testWorkerTransaction;\n`;

describe("[P0-20] scope import allowlists (C-12)", { timeout: 60_000 }, () => {
  // The first lint builds the TypeScript program for the whole project (cold, over 60 s on a busy laptop
  // during the full unit run): do it once in setup, so each test's timeout covers only its own lints.
  beforeAll(async () => {
    await eslint.lintText("export {};\n", { filePath: "src/server/repos/shops.ts" });
  }, 240_000);

  it("refuses systemScope in request code and repositories, allows it in jobs and the listed handler", async () => {
    expect(await restricted("src/server/repos/shops.ts", SYSTEM)).toEqual([
      expect.stringMatching(/systemScope \(BYPASSRLS, worker only\)/),
    ]);
    expect(await restricted("src/server/auth/staff-login.ts", SYSTEM)).toHaveLength(1);
    expect(await restricted("src/server/services/flags.ts", SYSTEM)).toHaveLength(1);
    expect(await restricted("src/server/jobs/relay.ts", SYSTEM)).toEqual([]);
    expect(await restricted("src/server/auth/lockout-email.ts", SYSTEM)).toEqual([]);
  });

  it("allows authScope only in the identity layer", async () => {
    expect(await restricted("src/server/repos/shops.ts", AUTH)).toHaveLength(1);
    expect(await restricted("src/server/jobs/relay.ts", AUTH)).toHaveLength(1);
    expect(await restricted("src/server/auth/staff-login.ts", AUTH)).toEqual([]);
    expect(await restricted("src/server/authz/principal.ts", AUTH)).toEqual([]);
  });

  it("keeps the raw role pools in the repo base and identity layer, and the owner DB in fixtures", async () => {
    expect(await restricted("src/server/services/flags.ts", DB)).toHaveLength(1);
    expect(await restricted("src/server/repos/_base.ts", DB)).toEqual([]);
    expect(await restricted("src/server/auth/auth.ts", DB)).toEqual([]);
    expect(await restricted("src/server/repos/_base.ts", OWNER)).toHaveLength(1);
    expect(await restricted("src/server/testing/factories.ts", OWNER)).toEqual([]);
  });

  it("[P4-09] P4-C close: keeps the test hooks' worker transaction (owner connection) in fixtures and tests (security L4)", async () => {
    for (const file of [
      "src/server/services/broadcasts.ts",
      "src/server/repos/broadcasts.ts",
      "src/server/jobs/relay.ts",
      "src/app/api/test/[action]/route.ts",
    ]) {
      expect(await restricted(file, TEST_WORKER)).toEqual([
        expect.stringMatching(/testWorkerTransaction\(\) runs on the owner connection/),
      ]);
    }
    expect(await restricted("src/server/testing/broadcasts.ts", TEST_WORKER)).toEqual([]);
  });
});

const REACT_EMAIL = `import { render } from "@react-email/render";\nexport const r = render;\n`;
const PROVIDER = `import { sendEmail } from "@/server/integrations/email";\nexport const s = sendEmail;\n`;

describe(
  "[P2-11] no email HTML outside the registry; providers only through the sender",
  { timeout: 60_000 },
  () => {
    it("refuses @react-email anywhere but src/server/emails", async () => {
      expect(await restricted("src/server/services/staff.ts", REACT_EMAIL)).toEqual([
        expect.stringMatching(/template registry/),
      ]);
      expect(await restricted("src/server/ops/alerts.ts", REACT_EMAIL)).toHaveLength(1);
      expect(await restricted("src/app/layout.tsx", REACT_EMAIL)).toHaveLength(1);
      expect(await restricted("src/server/jobs/relay.ts", REACT_EMAIL)).toHaveLength(1);
      expect(await restricted("src/server/emails/render.tsx", REACT_EMAIL)).toEqual([]);
      expect(await restricted("src/server/emails/layout.tsx", REACT_EMAIL)).toEqual([]);
    });

    it("refuses the provider module everywhere but the email sender", async () => {
      expect(await restricted("src/server/services/staff.ts", PROVIDER)).toEqual([
        expect.stringMatching(/sendTemplate/),
      ]);
      expect(await restricted("src/server/auth/magic-link.ts", PROVIDER)).toHaveLength(1);
      expect(await restricted("src/server/jobs/relay.ts", PROVIDER)).toHaveLength(1);
      expect(await restricted("src/server/emails/render.tsx", PROVIDER)).toHaveLength(1);
      expect(await restricted("src/server/emails/send.ts", PROVIDER)).toEqual([]);
    });

    it("refuses another @react-email package or path, and another spelling of the provider module", async () => {
      for (const spec of ["@react-email/button", "@react-email/render/node"]) {
        const code = `import { x } from "${spec}";\nexport const r = x;\n`;
        for (const file of ["src/server/services/staff.ts", "src/server/emails/render.tsx"])
          expect(await restricted(file, code), `${file} ← ${spec}`).toEqual([
            expect.stringMatching(/Only @react-email\/components/),
          ]);
      }
      for (const spec of ["../integrations/email", "@/server/integrations/email/index"]) {
        const code = `import { sendEmail } from "${spec}";\nexport const s = sendEmail;\n`;
        expect(await restricted("src/server/services/staff.ts", code), spec).toEqual([
          expect.stringMatching(/not a relative path/),
        ]);
      }
    });
  },
);

/** Messages of moz/admin-read for `code` linted as if it were `filePath` (type-aware). */
async function adminReadErrors(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "moz/admin-read")
    .map((m) => m.message);
}

const repo = (signature: string, body: string, doc = ""): string =>
  [
    'import "server-only";',
    'import type { AdminScope, CustomerScope, Scope } from "@/server/authz/scope";',
    'import { adminRead, transaction, withScope } from "./_base";',
    `${doc}export async function f${signature}: Promise<unknown> {`,
    `  return ${body};`,
    "}",
    "",
  ].join("\n");

describe(
  "[P1-01] C-34 moz/admin-read: admin cross-shop reads only through adminRead",
  { timeout: 60_000 },
  () => {
    beforeAll(async () => {
      await eslint.lintText("export {};\n", { filePath: "src/server/repos/shops.ts" });
    }, 240_000);

    const FILE = "src/server/repos/shops.ts";

    it("flags withScope / transaction with an AdminScope, a Scope union or a generic scope", async () => {
      for (const code of [
        repo("(scope: AdminScope)", "withScope(scope, async () => 1)"),
        repo("(scope: Scope)", "withScope(scope, async () => 1)"),
        repo("(scope: AdminScope)", "transaction(scope, async () => 1)"),
        repo("<S extends Scope>(scope: S)", "withScope(scope, async () => 1)"),
        repo("(scope: AdminScope)", "withScope(scope, async () => 1)", "// admin-scope: short\n"),
      ]) {
        expect(await adminReadErrors(FILE, code), code).toEqual([
          expect.stringMatching(/AdminScope.*adminRead/),
        ]);
      }
    });

    it("flags a renamed import too", async () => {
      const code = repo("(scope: AdminScope)", "run(scope, async () => 1)").replace(
        "import { adminRead, transaction, withScope }",
        "import { adminRead, withScope as run, transaction }",
      );
      expect(await adminReadErrors(FILE, code)).toHaveLength(1);
    });

    it("allows tenant scopes, adminRead and a stated reason", async () => {
      for (const code of [
        repo("(scope: CustomerScope)", "withScope(scope, async () => 1)"),
        repo(
          "(scope: AdminScope)",
          'adminRead(scope, { entity: "shops", reason: "support" }, async () => 1)',
        ),
        repo(
          "(scope: AdminScope)",
          "withScope(scope, async () => 1)",
          "/** admin-scope: a global admin-only row, no shop data */\n",
        ),
        repo(
          "(scope: AdminScope)",
          "withScope(scope, async () => 1) // admin-scope: an audited global write",
        ),
      ]) {
        expect(await adminReadErrors(FILE, code), code).toEqual([]);
      }
    });
  },
);

/** Messages of no-restricted-imports and no-restricted-syntax for `code` linted as if it were `filePath`. */
async function restrictedAny(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-syntax")
    .map((m) => m.message);
}

describe(
  "[P3-12] the scope rules can't be dodged by a relative or dynamic import (P3-D close, security review LOW 4)",
  { timeout: 60_000 },
  () => {
    it("refuses a relative import of authz/scope outside src/server/authz", async () => {
      for (const [file, spec] of [
        ["src/server/services/flags.ts", "../authz/scope"],
        ["src/server/repos/shops.ts", "../authz/scope"],
        ["src/server/jobs/relay.ts", "../authz/scope"],
        ["src/server/actionTemplate.ts", "./authz/scope"],
        ["src/features/wallet/view.ts", "../../server/authz/scope"],
        // Security re-review F-1: spellings TypeScript still resolves (moduleResolution: bundler).
        ["src/server/services/flags.ts", "@/server/authz/scope.js"],
        ["src/server/services/flags.ts", "../authz/scope.js"],
        ["src/server/services/flags.ts", "@/server/authz/../authz/scope"],
      ] as const) {
        const code = `import { ownerScopeForUnsubscribe } from "${spec}";\nexport const s = ownerScopeForUnsubscribe;\n`;
        expect(await restricted(file, code), `${file} ← ${spec}`).toEqual(
          expect.arrayContaining([expect.stringMatching(/@\/server\/authz\/scope/)]),
        );
      }
    });

    it("refuses a dynamic import of the scope module in the unsubscribe token module too (re-review F-3)", async () => {
      const code = `export async function f(): Promise<unknown> {\n  const m = await import("@/server/authz/scope");\n  return m.ownerScopeForUnsubscribe;\n}\n`;
      expect(await restrictedAny("src/server/security/unsubscribe-token.ts", code)).toEqual([
        expect.stringMatching(/dynamic import/),
      ]);
    });

    it("refuses systemScope through the @/server/authz barrel where the scope module's rule would (re-review F-2)", async () => {
      const code = `import { systemScope } from "@/server/authz";\nexport const s = systemScope("a real reason here");\n`;
      expect(await restricted("src/features/wallet/view.ts", code)).toEqual([
        expect.stringMatching(/systemScope \(BYPASSRLS, worker only\)/),
      ]);
      expect(await restricted("src/server/services/flags.ts", code)).toHaveLength(1);
      expect(await restricted("src/server/jobs/relay.ts", code)).toEqual([]);
    });

    it("keeps the authz layer's own ./scope imports", async () => {
      const code = `import { mintAdminScope } from "./scope";\nexport const m = mintAdminScope;\n`;
      expect(await restricted("src/server/authz/view-as.ts", code)).toEqual([]);
    });

    it("refuses a dynamic import whose module is not a plain string", async () => {
      for (const [file, arg] of [
        ["src/server/services/flags.ts", "`@/server/authz/scope`"],
        ["src/server/services/flags.ts", '"@/server/authz/" + "scope"'],
        ["scripts/lib/load-offers.ts", "`../../src/server/db/demo-market`"],
        ["src/server/services/flags.ts", 'Date.now() ? "@/server/authz/scope" : "node:fs"'],
        ["src/server/services/flags.ts", '"@/server/authz/scope" as string'],
      ] as const) {
        const code = `export async function f(): Promise<unknown> {\n  return import(${arg});\n}\n`;
        expect(await restrictedAny(file, code), `${file} ← ${arg}`).toEqual([
          expect.stringMatching(/plain string/),
        ]);
      }
    });

    it("refuses a dynamic import of the scope module", async () => {
      for (const spec of ["@/server/authz/scope", "../authz/scope", "@/server/authz/scope.js"]) {
        const code = `export async function f(): Promise<unknown> {\n  const m = await import("${spec}");\n  return m.ownerScopeForUnsubscribe;\n}\n`;
        expect(await restrictedAny("src/server/services/flags.ts", code), spec).toEqual([
          expect.stringMatching(/dynamic import/),
        ]);
      }
    });
  },
);

describe(
  "[P3-12] ownerScopeForJob only in the weekly owner email job (P3-D close, security review S1)",
  { timeout: 60_000 },
  () => {
    const JOB = `import { ownerScopeForJob } from "@/server/authz/scope";\nexport const o = ownerScopeForJob;\n`;

    it("refuses it in request code, repositories and other jobs, allows it in the weekly owner email job", async () => {
      expect(await restricted("src/server/services/flags.ts", JOB)).toEqual([
        expect.stringMatching(/ownerScopeForJob is only for/),
      ]);
      expect(await restricted("src/features/wallet/view.ts", JOB)).toHaveLength(1);
      expect(await restricted("src/server/repos/shops.ts", JOB)).toHaveLength(1);
      expect(await restricted("src/server/jobs/relay.ts", JOB)).toHaveLength(1);
      expect(await restricted("src/server/services/weekly-unsubscribe.ts", JOB)).toHaveLength(1);
      expect(await restricted("src/server/services/weekly-owner-email-job.ts", JOB)).toEqual([]);
    });
  },
);

describe(
  "[P3-14] ownerScopeForDemoSeed only in the demo seed's engagement module (step B2, security design check item 3)",
  { timeout: 60_000 },
  () => {
    const SEED = `import { ownerScopeForDemoSeed } from "@/server/authz/scope";\nexport const o = ownerScopeForDemoSeed;\n`;

    it("refuses it in request code, services, jobs and the rest of the seed; allows it in demo-engagement.ts", async () => {
      expect(await restricted("src/server/services/flags.ts", SEED)).toEqual([
        expect.stringMatching(/ownerScopeForDemoSeed is only for/),
      ]);
      expect(await restricted("src/features/wallet/view.ts", SEED)).toHaveLength(1);
      expect(await restricted("src/server/repos/shops.ts", SEED)).toHaveLength(1);
      expect(await restricted("src/server/jobs/relay.ts", SEED)).toHaveLength(1);
      expect(await restricted("src/server/db/demo-seed.ts", SEED)).toHaveLength(1);
      expect(await restricted("src/server/db/seed.ts", SEED)).toHaveLength(1);
      expect(await restricted("src/server/services/weekly-owner-email-job.ts", SEED)).toHaveLength(
        1,
      );
      expect(await restricted("src/server/db/demo-engagement.ts", SEED)).toEqual([]);
    });

    it("refuses a relative path to the scope module and a dynamic import of it", async () => {
      const relative = `import { ownerScopeForDemoSeed } from "../authz/scope";\nexport const o = ownerScopeForDemoSeed;\n`;
      expect(await restricted("src/server/db/demo-seed.ts", relative)).toEqual(
        expect.arrayContaining([expect.stringMatching(/@\/server\/authz\/scope/)]),
      );
      const dynamic = `export async function f(): Promise<unknown> {\n  const m = await import("@/server/authz/scope");\n  return m.ownerScopeForDemoSeed;\n}\n`;
      expect(await restrictedAny("src/server/db/demo-seed.ts", dynamic)).toEqual([
        expect.stringMatching(/dynamic import/),
      ]);
    });
  },
);

const DEMO_SEED_SCOPE = `import { ownerScopeForDemoSeed } from "@/server/authz/scope";\nexport const s = ownerScopeForDemoSeed;\n`;
const JOB_SCOPE = `import { ownerScopeForJob } from "@/server/authz/scope";\nexport const s = ownerScopeForJob;\n`;
const MINT_SHOP = `import { mintShopScope } from "@/server/authz/scope";\nexport const s = mintShopScope;\n`;
const RELATIVE_SCOPE = `import { systemScope } from "../src/server/authz/scope";\nexport const s = systemScope;\n`;

describe(
  "[P3-14] CLI scripts keep the opt-in scope rules (B2 security review L2)",
  { timeout: 60_000 },
  () => {
    it("refuses the owner scopes, email HTML, the provider and a relative scope path in a script", async () => {
      expect(await restricted("scripts/integrity-check.ts", DEMO_SEED_SCOPE)).toEqual([
        expect.stringMatching(/ownerScopeForDemoSeed is only for/),
      ]);
      expect(await restricted("scripts/lib/load-offers.ts", JOB_SCOPE)).toEqual([
        expect.stringMatching(/ownerScopeForJob is only for/),
      ]);
      expect(await restricted("scripts/integrity-check.ts", REACT_EMAIL)).toHaveLength(1);
      expect(await restricted("scripts/integrity-check.ts", PROVIDER)).toHaveLength(1);
      expect(await restricted("scripts/integrity-check.ts", OWNER)).toHaveLength(1);
      expect(await restricted("scripts/integrity-check.ts", RELATIVE_SCOPE)).toEqual([
        expect.stringMatching(/not a relative path/),
      ]);
    });

    it("refuses a scope cast and a dynamic import of the scope module in a script (L security review LOW-1)", async () => {
      const cast = `import type { ShopScope } from "@/server/authz/scope";\nexport const s = {} as ShopScope;\n`;
      const verified = `import type { VerifiedUnsubscribe } from "@/server/security/unsubscribe-token";\nexport const v = {} as VerifiedUnsubscribe;\n`;
      const dynamic = `export async function f(): Promise<unknown> {\n  const m = await import("@/server/authz/scope");\n  return m.ownerScopeForJob;\n}\n`;
      expect(await restrictedAny("scripts/integrity-check.ts", cast)).toEqual([
        expect.stringMatching(/never a cast/),
      ]);
      expect(await restrictedAny("scripts/integrity-check.ts", verified)).toEqual([
        expect.stringMatching(/never a cast/),
      ]);
      expect(await restrictedAny("scripts/lib/load-offers.ts", dynamic)).toEqual([
        expect.stringMatching(/dynamic import/),
      ]);
    });

    it("allows the cross-tenant CLI imports scripts are built on, and the provider in the email preview", async () => {
      expect(await restricted("scripts/integrity-check.ts", SYSTEM)).toEqual([]);
      expect(await restricted("scripts/lib/load-offers.ts", MINT_SHOP)).toEqual([]);
      expect(await restricted("scripts/lib/load-seed-main.ts", DB)).toEqual([]);
      expect(await restricted("scripts/email-preview.ts", PROVIDER)).toEqual([]);
      expect(await restricted("scripts/email-preview.ts", DEMO_SEED_SCOPE)).toHaveLength(1);
    });
  },
);

describe(
  "[P4-08] device signals only in the fraud jobs, the sign-in hook and the two capture services (C-102, COMPLIANCE §2.8)",
  { timeout: 60_000 },
  () => {
    const SIGNAL = `import { sharedDeviceSignals } from "@/server/auth/device-signal";\nexport const s = sharedDeviceSignals;\n`;

    it("allows the fraud jobs, the auth hook, the approvals and points-request services", async () => {
      expect(await restricted("src/server/jobs/fraud-award-check.ts", SIGNAL)).toEqual([]);
      expect(await restricted("src/server/jobs/fraud-referral.ts", SIGNAL)).toEqual([]);
      expect(await restricted("src/server/auth/auth.ts", SIGNAL)).toEqual([]);
      expect(await restricted("src/server/services/approvals.ts", SIGNAL)).toEqual([]);
      expect(await restricted("src/server/services/point-requests.ts", SIGNAL)).toEqual([]);
    });

    it("refuses marketing, analytics, notifications, exports, other jobs, other auth code and UI", async () => {
      expect(await restricted("src/server/services/analytics.ts", SIGNAL)).toEqual([
        expect.stringMatching(/Device signals are for fraud rules only/),
      ]);
      for (const file of [
        "src/server/services/offers.ts",
        "src/server/services/notification-inbox.ts",
        "src/server/services/customer-export.ts",
        "src/server/jobs/dsar-export-job.ts",
        "src/server/jobs/relay.ts",
        "src/server/auth/staff-login.ts",
        "src/server/repos/shops.ts",
        "src/features/wallet/view.ts",
      ]) {
        expect(await restricted(file, SIGNAL), file).toHaveLength(1);
      }
    });
  },
);

describe(
  "[P4-10] the demo market seed's mints, module and autoplayer (step D1, security design check HIGH 1)",
  { timeout: 60_000 },
  () => {
    const MINTS = `import { customerScopeForDemoSeed, moderatorScopeForDemoSeed } from "@/server/authz/scope";\nexport const m = [customerScopeForDemoSeed, moderatorScopeForDemoSeed];\n`;
    const MARKET = `import { seedDemoMarket } from "@/server/db/demo-market";\nexport const s = seedDemoMarket;\n`;
    const PLAYS = `import { demoPlay } from "@/server/db/demo-game-plays";\nexport const p = demoPlay;\n`;

    it("allows the mints only in demo-market.ts", async () => {
      expect(await restricted("src/server/services/flags.ts", MINTS)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/only for src\/server\/db\/demo-market\.ts/),
        ]),
      );
      for (const file of [
        "src/features/wallet/view.ts",
        "src/server/repos/shops.ts",
        "src/server/jobs/relay.ts",
        "src/server/db/demo-seed.ts",
        "src/server/db/demo-engagement.ts",
        "src/server/db/seed.ts",
        "scripts/integrity-check.ts",
      ])
        expect((await restricted(file, MINTS)).length, file).toBeGreaterThan(0);
      expect(await restricted("src/server/db/demo-market.ts", MINTS)).toEqual([]);
    });

    it("lets only demo-seed.ts run the market seed, and only demo-market.ts the autoplayer", async () => {
      for (const file of [
        "src/server/services/flags.ts",
        "src/server/db/seed.ts",
        "src/server/db/demo-engagement.ts",
        "scripts/integrity-check.ts",
      ])
        expect(await restricted(file, MARKET), file).toEqual([
          expect.stringMatching(/run only by src\/server\/db\/demo-seed\.ts/),
        ]);
      expect(await restricted("src/server/db/demo-seed.ts", MARKET)).toEqual([]);
      for (const file of [
        "src/server/services/game.ts",
        "src/server/db/demo-seed.ts",
        "src/features/game/actions.ts",
        "scripts/integrity-check.ts",
      ])
        expect(await restricted(file, PLAYS), file).toEqual([
          expect.stringMatching(/autoplayer is only for/),
        ]);
      expect(await restricted("src/server/db/demo-market.ts", PLAYS)).toEqual([]);
    });

    it("refuses a relative path to either module and a dynamic import of them", async () => {
      const relative = `import { seedDemoMarket } from "./demo-market";\nexport const s = seedDemoMarket;\n`;
      expect(await restricted("src/server/db/demo-seed.ts", relative)).toEqual([
        expect.stringMatching(/not a relative path/),
      ]);
      const relativePlays = `import { demoPlay } from "../db/demo-game-plays.ts";\nexport const p = demoPlay;\n`;
      expect(await restricted("src/server/services/game.ts", relativePlays)).toEqual([
        expect.stringMatching(/not a relative path/),
      ]);
      for (const mod of ["@/server/db/demo-market", "./demo-game-plays"]) {
        const dynamic = `export async function f(): Promise<unknown> {\n  return import("${mod}");\n}\n`;
        expect(await restrictedAny("src/server/db/seed.ts", dynamic), mod).toEqual([
          expect.stringMatching(/dynamic import of the demo market modules/),
        ]);
      }
    });

    const PHOTOS = `import { removeListingPhotoFiles } from "@/server/db/demo-photos";\nexport const r = removeListingPhotoFiles;\n`;

    it("lets only demo-seed.ts and demo-market.ts import the demo photos module (D2 security review MEDIUM 1)", async () => {
      for (const file of ["src/server/db/demo-seed.ts", "src/server/db/demo-market.ts"])
        expect(await restricted(file, PHOTOS), file).toEqual([]);
      for (const file of [
        "src/server/services/uploads.ts",
        "src/server/jobs/images-pipeline.ts",
        "src/server/db/seed.ts",
        "src/server/db/demo-engagement.ts",
        "src/features/marketplace/actions.ts",
        "scripts/integrity-check.ts",
      ])
        expect(await restricted(file, PHOTOS), file).toEqual([
          expect.stringMatching(
            /only for src\/server\/db\/demo-seed\.ts and src\/server\/db\/demo-market\.ts/,
          ),
        ]);
    });

    it("refuses a relative path to the demo photos module and a dynamic import of it", async () => {
      for (const mod of [
        "./demo-photos",
        "../db/demo-photos.ts",
        "@/server/db/../db/demo-photos",
      ]) {
        const relative = `import { removeListingPhotoFiles } from "${mod}";\nexport const r = removeListingPhotoFiles;\n`;
        expect(await restricted("src/server/db/demo-seed.ts", relative), mod).toEqual([
          expect.stringMatching(/not a relative path/),
        ]);
      }
      for (const mod of ["@/server/db/demo-photos", "./demo-photos.js"]) {
        const dynamic = `export async function f(): Promise<unknown> {\n  return import("${mod}");\n}\n`;
        expect(await restrictedAny("src/server/db/seed.ts", dynamic), mod).toEqual([
          expect.stringMatching(/dynamic import of the demo market modules/),
        ]);
      }
    });
  },
);
