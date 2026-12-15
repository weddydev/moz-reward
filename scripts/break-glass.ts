/**
 * The sealed break-glass admin owner (P5-07, plan docs/plans/p5-07.md row 7; RUNBOOK "Break-glass account").
 *
 *   pnpm admin:break-glass generate --out <file> --email <address> [--name <name>]   (laptop)
 *     Writes fresh credentials (password, TOTP secret and its otpauth URI) as JSON to a new 0600 file. Nothing secret
 *     is printed. Import the file into the password manager (H-105), pipe it to `create`, then delete it.
 *   node cli/break-glass.mjs create < <file>                                         (host, worker container)
 *     Reads that JSON on stdin only (never argv, env or shell history), hashes and encrypts on the host and creates
 *     the account as moz_worker. Refuses a second break-glass account or an address already in use.
 *   node cli/break-glass.mjs remove --confirm                                        (host)
 *     Removes it (rotation: remove, then generate + create again).
 * Exit codes: 0 done; 1 refused or failed; 2 bad arguments.
 */
import "./load-env";
import { open } from "node:fs/promises";
import { parseArgs } from "node:util";
import { breakGlassInputSchema, newBreakGlassSecrets } from "@/lib/break-glass";
import { isDirectRun } from "@/lib/is-direct-run";
import { totpUri } from "@/lib/totp-secret";
import { systemScope } from "@/server/authz/scope";

const USAGE =
  "usage: break-glass generate --out <file> --email <address> [--name <name>] | create (JSON on stdin) | remove --confirm";

export async function generate(out: string, email: string, name: string): Promise<void> {
  const secrets = newBreakGlassSecrets();
  const input = breakGlassInputSchema.parse({ email, name, ...secrets });
  const body = JSON.stringify(
    { ...input, otpauthUri: totpUri(input.totpSecret, input.email) },
    null,
    2,
  );
  // "wx": never overwrite an existing file; 0600 from the start (no window with wider rights).
  const file = await open(out, "wx", 0o600);
  try {
    await file.writeFile(`${body}\n`, "utf8");
  } finally {
    await file.close();
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) throw new Error("create reads the credentials file on stdin: pipe it");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.length > 8 * 1024) throw new Error("stdin is larger than a credentials file");
  return text;
}

async function main(): Promise<number> {
  let parsed: ReturnType<
    typeof parseArgs<{
      options: {
        out: { type: "string" };
        email: { type: "string" };
        name: { type: "string" };
        confirm: { type: "boolean" };
      };
      allowPositionals: true;
    }>
  >;
  try {
    parsed = parseArgs({
      options: {
        out: { type: "string" },
        email: { type: "string" },
        name: { type: "string" },
        confirm: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    console.error(`break-glass: ${(err as Error).message}\n${USAGE}`);
    return 2;
  }
  const [command, ...extra] = parsed.positionals;
  const { values } = parsed;
  if (extra.length > 0) {
    console.error(USAGE);
    return 2;
  }

  if (command === "generate") {
    if (!values.out || !values.email) {
      console.error(USAGE);
      return 2;
    }
    await generate(values.out, values.email, values.name ?? "Break-glass admin");
    console.warn(
      `break-glass: credentials written to ${values.out} (0600). Import it into the password manager, pipe it to ` +
        "`create` on the host, then delete it (RUNBOOK).",
    );
    return 0;
  }

  if (command !== "create" && command !== "remove") {
    console.error(USAGE);
    return 2;
  }
  if (command === "remove" && values.confirm !== true) {
    console.error("break-glass: remove needs --confirm");
    return 2;
  }

  // Host side: the database as moz_worker (the seal lets no other role touch the row), env validated at boot.
  const { setDbProcess } = await import("@/server/db/client");
  const { bootOrExit, runBootChecks } = await import("@/server/boot");
  const { env } = await import("@/server/env");
  const { BreakGlassRefused, createBreakGlassAccount, removeBreakGlassAccount } =
    await import("@/server/services/break-glass-account");
  setDbProcess("worker");
  await bootOrExit(runBootChecks);
  const scope = systemScope(
    "break-glass CLI: create or remove the sealed owner (moz_worker, P5-07)",
  );
  try {
    if (command === "remove") {
      const removed = await removeBreakGlassAccount(scope);
      console.warn(
        removed
          ? `break-glass: removed account ${removed.userId} (sessions, second factor and password deleted)`
          : "break-glass: there is no break-glass account",
      );
      return 0;
    }
    const input = breakGlassInputSchema.safeParse(JSON.parse(await readStdin()));
    if (!input.success) {
      // Field names only: the values are secrets.
      const fields = [...new Set(input.error.issues.map((i) => i.path.join(".") || "(root)"))];
      console.error(`break-glass: the credentials file is not valid (${fields.join(", ")})`);
      return 1;
    }
    const made = await createBreakGlassAccount(scope, input.data, {
      authSecret: env().AUTH_SECRET,
    });
    console.warn(`break-glass: created account ${made.userId} (admin owner, sealed)`);
    return 0;
  } catch (err) {
    if (err instanceof BreakGlassRefused) {
      console.error(`break-glass: refused: ${err.message}`);
      return 1;
    }
    if (err instanceof SyntaxError) {
      console.error("break-glass: stdin is not JSON");
      return 1;
    }
    throw err;
  }
}

if (isDirectRun(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      // Never the error object itself: it could hold a parsed secret.
      console.error(`break-glass: failed: ${err instanceof Error ? err.name : "error"}`);
      process.exit(1);
    },
  );
}
