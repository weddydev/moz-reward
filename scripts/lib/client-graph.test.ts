import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directiveOf, importSpecifiers, packageOf, packagesReached } from "./client-graph";

describe("[P5-08] client-graph: packages a client module reaches", () => {
  let root: string;
  const put = (rel: string, body: string): void => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  };

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "client-graph-"));
    put(
      "src/a/Entry.tsx",
      `"use client";\nimport { x } from "./helper";\nimport { y } from "@/lib/shared";\nimport type { T } from "@/lib/typed";\nimport { act } from "./actions";\n`,
    );
    put("src/a/helper.ts", `export { x } from "@/lib/deep";\n`);
    put("src/lib/deep/index.ts", `import { z } from "zod";\nexport const x = z;\n`);
    put("src/lib/shared.ts", `import "@scope/pkg/sub";\nexport const y = 1;\n`);
    put("src/lib/typed.ts", `import { never } from "typed-only";\nexport type T = 1;\n`);
    put(
      "src/a/actions.ts",
      `"use server";\nimport { db } from "server-only-pkg";\nexport async function act() {}\n`,
    );
    put("src/a/Cycle.tsx", `"use client";\nimport { b } from "./b";\n`);
    put("src/a/b.ts", `import { c } from "./Cycle";\nexport const b = 1;\n`);
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("follows value imports and re-exports through @/ and relative paths, with the chain", () => {
    const reach = packagesReached(root, path.join(root, "src/a/Entry.tsx"), ["zod", "@scope/pkg"]);
    expect(reach).toEqual([
      { pkg: "zod", via: ["src/a/Entry.tsx", "src/a/helper.ts", "src/lib/deep/index.ts"] },
      { pkg: "@scope/pkg", via: ["src/a/Entry.tsx", "src/lib/shared.ts"] },
    ]);
  });

  it("skips type-only imports and stops at a use-server module", () => {
    const reach = packagesReached(root, path.join(root, "src/a/Entry.tsx"), [
      "typed-only",
      "server-only-pkg",
    ]);
    expect(reach).toEqual([]);
  });

  it("ends on an import cycle", () => {
    expect(packagesReached(root, path.join(root, "src/a/Cycle.tsx"), ["zod"])).toEqual([]);
  });

  it("parses specifiers, packages and directives", () => {
    expect(
      importSpecifiers(
        `import a from "a";\nexport * from "./b";\nexport type { C } from "c";\nimport type D from "d";\nimport "e/f";`,
      ),
    ).toEqual(["a", "./b", "e/f"]);
    expect([
      packageOf("@simplewebauthn/browser"),
      packageOf("zod/v4"),
      packageOf("@/lib/x"),
      packageOf("node:fs"),
    ]).toEqual(["@simplewebauthn/browser", "zod", null, null]);
    expect([
      directiveOf(`// note\n"use client";`),
      directiveOf(`'use server'`),
      directiveOf(`import "x";`),
    ]).toEqual(["client", "server", null]);
  });
});
