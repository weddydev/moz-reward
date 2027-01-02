import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  bundleOne,
  CLI_ENTRIES,
  cliEntriesFor,
  STAGING_ONLY_CLIS,
  guardDirectRun,
  pdfkitFontRequires,
  strayGuardProblem,
  unresolvedSubpathImports,
} from "./bundle-cli";

describe("[P0-15] bundle-cli: one bundle per entry; only the entry keeps its direct-run guard", () => {
  const guarded = `if (isDirectRun(import.meta.url)) {\n  main();\n}\n`;

  it("keeps the guard in the entry module (the bundle's own URL is argv[1])", () => {
    expect(
      guardDirectRun(guarded, "/repo/src/server/db/seed.ts", "/repo/src/server/db/seed.ts"),
    ).toBe(guarded);
  });

  it("turns every other module's guard into false, so importing seed.ts never runs the seed", () => {
    // In a bundle every module shares the bundle's import.meta.url: without this, demo:credentials (which
    // imports seed.ts) would also run the seed's main().
    const out = guardDirectRun(
      guarded,
      "/repo/src/server/db/seed.ts",
      "/repo/scripts/demo-credentials.ts",
    );
    expect(out).not.toContain("isDirectRun(import.meta.url)");
    expect(out).toContain("if (false");
  });

  it("fails the build when a differently written guard survives in a bundle", () => {
    const entry = `main();\n`;
    expect(strayGuardProblem(entry, `x();\n`)).toBeNull();
    expect(strayGuardProblem(entry, `if (isDirectRun(import.meta.url, argv)) seed();`)).toMatch(
      /1 isDirectRun\( calls in the bundle, expected 0/,
    );
    expect(strayGuardProblem(guarded, guarded)).toBeNull();
  });

  it("matches Windows and POSIX paths alike", () => {
    expect(guardDirectRun(guarded, "C:\\repo\\src\\a.ts", "C:/repo/src/a.ts")).toBe(guarded);
  });

  it("bundles the worker and every CLI the release and the RUNBOOK run on the host", () => {
    expect(Object.keys(CLI_ENTRIES).sort()).toEqual(
      [
        "audit-verify",
        "banner-render",
        "break-glass",
        "demo-credentials",
        "demo-signin-check",
        "fraud-latency",
        "image-thread",
        "integrity-check",
        "load-reconcile",
        "load-seed",
        "keys-reencrypt",
        "keys-rehash",
        "migrate",
        "queue-lag",
        "relay",
        "seed",
        "shop-move",
        "synthetic-check",
        "worker",
      ].sort(),
    );
  });
});

describe("[P1-12] bundle-cli: a bundled worker renders the receipt PDF outside the source tree (MOZREWARDS-D)", () => {
  it("finds a package-private #subpath specifier left in a runtime require or import", () => {
    expect(
      unresolvedSubpathImports(`const f = () => require$1('#standard-fonts/Helvetica');`),
    ).toEqual(["#standard-fonts/Helvetica"]);
    expect(unresolvedSubpathImports(`await import("#zlib"); require("#fs")`)).toEqual([
      "#zlib",
      "#fs",
    ]);
    expect(
      unresolvedSubpathImports(`const s = "#ffffff"; el.querySelector('#id'); a('#b')`),
    ).toEqual([]);
  });

  it("rewrites pdfkit's font requires and fails loudly once pdfkit stops loading fonts that way", () => {
    expect(pdfkitFontRequires(`Helvetica: () => require$1('#standard-fonts/Helvetica'),`)).toBe(
      `Helvetica: () => require('#standard-fonts/Helvetica'),`,
    );
    expect(() => pdfkitFontRequires(`import Helvetica from "./Helvetica.mjs";`)).toThrow(
      /MOZREWARDS-D/,
    );
  });

  it("renders a receipt with the standard Helvetica font from a bundle with no package.json beside it", async () => {
    // Staging (27 Nov, MOZREWARDS-D): /app/cli/worker.mjs threw `Cannot find module '#standard-fonts/Helvetica'`:
    // pdfkit loads its fonts through createRequire(import.meta.url), which esbuild can't follow, so the
    // bundle resolved the specifier against /app/package.json. The bundle runs here from an empty temp dir.
    const dir = await mkdtemp(path.join(tmpdir(), "moz-bundle-"));
    try {
      const entry = path.join(dir, "render.ts");
      await writeFile(
        entry,
        [
          `import { renderReceiptPdf } from ${JSON.stringify(path.resolve("src/server/jobs/receipt-pdf.ts"))};`,
          "const pdf = await renderReceiptPdf(7, {",
          `  shopName: "Joe's Café", address: "1 High St, Leeds, LS1 1AA", vatNumber: null,`,
          `  requestedAt: "2026-11-07T13:58:00.000Z", approvedAt: "2026-11-07T14:05:00.000Z",`,
          `  items: ["Flat white"], amountPence: 1250, goldEarned: 12, bonusGold: 0, staffInitials: "MS",`,
          "});",
          'process.stdout.write(`${pdf.subarray(0, 5).toString("latin1")} ${String(pdf.length)}`);',
        ].join("\n"),
      );
      const outfile = path.join(dir, "out", "render.mjs");
      await bundleOne(entry, outfile);
      const run = spawnSync(process.execPath, [outfile], {
        cwd: dir,
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const [magic, size] = run.stdout.split(" ");
      expect(magic).toBe("%PDF-");
      expect(Number(size)).toBeGreaterThan(1000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("[P2-05] bundle-cli: only the image thread loads sharp", () => {
  it("keeps sharp out of worker.mjs (main thread) and in image-thread.mjs", async () => {
    // CI 46478697701: images-job.ts imported ImageRejected from process.ts, so worker.mjs imported sharp
    // (libvips) on the main thread for nothing, and failed to start where sharp can't be resolved (KI-116).
    const dir = await mkdtemp(path.join(tmpdir(), "moz-bundle-"));
    const importsSharp =
      /\bfrom\s*["']sharp["']|\bimport\(\s*["']sharp["']\s*\)|\brequire\(\s*["']sharp["']\s*\)/;
    try {
      const worker = path.join(dir, "worker.mjs");
      const thread = path.join(dir, "image-thread.mjs");
      await bundleOne(CLI_ENTRIES.worker, worker);
      await bundleOne(CLI_ENTRIES["image-thread"], thread);
      const banner = path.join(dir, "banner-render.mjs");
      await bundleOne(CLI_ENTRIES["banner-render"], banner);
      const workerSource = await readFile(worker, "utf8");
      expect(importsSharp.test(workerSource)).toBe(false);
      // KI-352: nothing the worker loads may reach `auth/step-up` (argon2): it would not start without that package.
      expect(workerSource).not.toMatch(/^import [^\n]*"@node-rs\/argon2"/m);
      expect(importsSharp.test(await readFile(thread, "utf8"))).toBe(true);
      // P3-04: the banner renderer is its own process (its SVG loader never opens in the worker's process).
      expect(importsSharp.test(await readFile(banner, "utf8"))).toBe(true);
      expect(workerSource).not.toContain("VipsForeignLoadSvgBuffer");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("[P2-16] staging-only CLIs", () => {
  it("[P2-16] a production image leaves out the load seed; staging and local builds keep it", () => {
    const names = (appEnv: string | undefined) => cliEntriesFor(appEnv).map(([n]) => n);
    expect(names("production")).not.toContain("load-seed");
    expect(names("production")).toContain("migrate");
    expect(names("production")).toHaveLength(
      Object.keys(CLI_ENTRIES).length - STAGING_ONLY_CLIS.length,
    );
    expect(names("staging")).toContain("load-seed");
    expect(names(undefined)).toContain("load-seed");
    // Fails closed: an unknown value (a typo) leaves it out too.
    expect(names("prod")).not.toContain("load-seed");
    expect(names("Staging")).not.toContain("load-seed");
  });

  it("[P4-08] the fraud latency probe (C-312) is staging-only too: it mints staff, owner and customer scopes", () => {
    const names = (appEnv: string | undefined) => cliEntriesFor(appEnv).map(([n]) => n);
    expect(STAGING_ONLY_CLIS).toContain("fraud-latency");
    expect(names("production")).not.toContain("fraud-latency");
    expect(names("prod")).not.toContain("fraud-latency");
    expect(names("staging")).toContain("fraud-latency");
    expect(names("test")).toContain("fraud-latency");
  });
});
