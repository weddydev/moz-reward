import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type * as DbClient from "@/server/db/client";
import type { PageAnswer } from "./lib/synthetic-check";

vi.mock("./lib/synthetic-session", () => ({
  mintSyntheticSession: vi.fn(() =>
    Promise.resolve({ cookieName: "moz.session_token", cookie: "tok.sig" }),
  ),
  deleteSyntheticSessions: vi.fn(() => Promise.resolve(1)),
  countSyntheticSessions: vi.fn(() => Promise.resolve(0)),
  recordSyntheticRun: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/server/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof DbClient>()),
  setDbProcess: vi.fn(),
}));
vi.mock("@/server/boot", () => ({
  runBootChecks: vi.fn(),
  bootOrExit: vi.fn(() => Promise.reject(new Error("stop after the boot checks"))),
}));
const session = await import("./lib/synthetic-session");
const { setDbProcess } = await import("@/server/db/client");
const { bootOrExit, runBootChecks } = await import("@/server/boot");
const { checkPages, main, runSyntheticCheck } = await import("./synthetic-check");

const titles: Record<string, string> = {
  "/": "Moz Rewards",
  "/sign-in": "Sign in · Moz Rewards",
  "/staff/sign-in": "Staff sign in · Moz Rewards",
  "/wallet": "Wallet · Moz Rewards",
  "/offers": "Offers · Moz Rewards",
};
const page = (path: string, status = 200): PageAnswer => ({
  status,
  headers: new Headers({ "content-type": "text/html", "cache-control": "private, no-store" }),
  body: `<title>${titles[path] ?? ""}</title>`,
});

describe("[P5-12] synthetic check CLI (step D)", () => {
  it("[P5-12] marks its process kind first, then runs the boot role checks on its two pools, before anything else (KI-272)", async () => {
    await expect(main()).rejects.toThrow("stop after the boot checks");
    expect(setDbProcess).toHaveBeenCalledWith("synthetic");
    expect(bootOrExit).toHaveBeenCalledWith(runBootChecks);
    expect(vi.mocked(setDbProcess).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(bootOrExit).mock.invocationCallOrder[0] ?? 0,
    );
    expect(session.mintSyntheticSession).not.toHaveBeenCalled();
  });

  it("[P5-12] only this CLI (and tests) selects the synthetic process kind", () => {
    // Read from disk, not `git grep`: Stryker runs this in `.stryker-tmp`, which git ignores, so git found nothing
    // there and the mutation step's first run failed.
    const byFile = new Map<string, string[]>();
    const files = ["src", "scripts"]
      .flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile() && /\.(?:[cm]?[jt]sx?|sh|json)$/.test(f.name))
      .map((f) => join(f.parentPath, f.name).replaceAll("\\", "/"))
      .sort();
    for (const file of files) {
      const args = [...readFileSync(file, "utf8").matchAll(/setDbProcess\(([^)\n]*)\)/g)].map((m) =>
        (m[1] ?? "").trim(),
      );
      if (args.length > 0) byFile.set(file, args);
    }
    const picks = (want: (arg: string) => boolean): string[] =>
      [...byFile].filter(([f, args]) => !f.endsWith(".test.ts") && args.some(want)).map(([f]) => f);
    // Any quote style; an argument that isn't a literal can't hide it (the declaration and prose aside).
    const literal = /^(["'`])([a-z]*)\1$/;
    expect(picks((a) => literal.exec(a)?.[2] === "synthetic")).toEqual([
      "scripts/synthetic-check.ts",
    ]);
    expect(picks((a) => a !== "" && !literal.test(a))).toEqual([
      "scripts/load-seed.ts", // setDbProcess(kind): "web" | "worker" (below)
      "src/server/db/client.ts", // the declaration
    ]);
    expect(readFileSync("scripts/lib/load-seed-main.ts", "utf8")).toContain(
      'prepare: (kind: "web" | "worker") => Promise<void>',
    );
  });
});

describe("[P5-12] synthetic check runner (step D)", () => {
  it("[P5-12] sends the cookie to the signed-in pages only, and records a passing run", async () => {
    const seen: Array<[string, string | null]> = [];
    const lines: string[] = [];
    const ok = await runSyntheticCheck(
      (path, cookie) => {
        seen.push([path, cookie]);
        return Promise.resolve(page(path));
      },
      { retryDelayMs: 0, write: (l) => lines.push(l) },
    );
    expect(ok).toBe(true);
    expect(seen).toEqual([
      ["/", null],
      ["/sign-in", null],
      ["/staff/sign-in", null],
      ["/wallet", "moz.session_token=tok.sig"],
      ["/offers", "moz.session_token=tok.sig"],
    ]);
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).not.toContain("tok.sig");
    expect(session.deleteSyntheticSessions).toHaveBeenCalled();
    expect(session.recordSyntheticRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: true, checks: 5, failed: 0, refused: false }),
    );
  });

  it("[P5-12] retries a failing page once; a second failure fails the run and still cleans up", async () => {
    let wallet = 0;
    const ok = await runSyntheticCheck(
      (path) => {
        if (path === "/wallet") wallet += 1;
        return Promise.resolve(path === "/wallet" ? page(path, 307) : page(path));
      },
      { retryDelayMs: 0, write: () => {} },
    );
    expect(ok).toBe(false);
    expect(wallet).toBe(2);
    expect(session.recordSyntheticRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: false, checks: 5, failed: 1 }),
    );
    // A page that passes on its retry passes.
    let first = true;
    const results = await checkPages(
      (path) => {
        if (path === "/" && first) {
          first = false;
          return Promise.reject(new TypeError("fetch failed"));
        }
        return Promise.resolve(page(path));
      },
      "c=1",
      { retryDelayMs: 0 },
    );
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it("[P5-12] a refused account loads no page and records a refused, failed run", async () => {
    vi.mocked(session.mintSyntheticSession).mockRejectedValueOnce(
      new Error("synthetic session refused: the test account is blocked"),
    );
    const fetchPage = vi.fn((path: string) => Promise.resolve(page(path)));
    const lines: string[] = [];
    expect(await runSyntheticCheck(fetchPage, { write: (l) => lines.push(l) })).toBe(false);
    expect(fetchPage).not.toHaveBeenCalled();
    expect(lines).toEqual([
      "synthetic check: synthetic session refused: the test account is blocked",
    ]);
    expect(session.recordSyntheticRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: false, refused: true, checks: 0 }),
    );
  });

  it("[P5-12] a session left after clean-up fails the run", async () => {
    vi.mocked(session.countSyntheticSessions).mockResolvedValueOnce(1);
    const ok = await runSyntheticCheck((path) => Promise.resolve(page(path)), {
      retryDelayMs: 0,
      write: () => {},
    });
    expect(ok).toBe(false);
    expect(session.recordSyntheticRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: false, failed: 1 }),
    );
  });
});

/** An import of the session-minting module (static, dynamic, require); a comment naming the file is fine. */
const IMPORTS_SYNTHETIC_SESSION =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'][^"']*synthetic-session(?:\.[a-z]+)?["']/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sourceFiles(join(dir, e.name))
      : /\.(ts|tsx|mjs|js)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

describe("[P5-12] the synthetic session stays CLI-only (design check)", () => {
  it("[P5-12] the import pattern catches every form", () => {
    expect(IMPORTS_SYNTHETIC_SESSION.test('import { x } from "./lib/synthetic-session";')).toBe(
      true,
    );
    expect(
      IMPORTS_SYNTHETIC_SESSION.test('await import("../scripts/lib/synthetic-session.ts")'),
    ).toBe(true);
    expect(IMPORTS_SYNTHETIC_SESSION.test("// see scripts/lib/synthetic-session.ts")).toBe(false);
  });

  it("[P5-12] nothing under src/ imports the session-minting module", () => {
    const importers = sourceFiles("src").filter((f) =>
      IMPORTS_SYNTHETIC_SESSION.test(readFileSync(f, "utf8")),
    );
    expect(importers).toEqual([]);
  });
});
