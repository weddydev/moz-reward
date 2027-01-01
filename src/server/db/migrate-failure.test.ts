import { spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { migrationFailure, MissingExtensionError } from "./migrate";

/** P5-14: what a failed migration prints goes into a public Actions log. */
describe("[P5-14] a failed migration's log line", () => {
  it("names the error, its code and the index, never the row's values", () => {
    const err = Object.assign(
      new Error('could not create unique index "passkeys_credential_id_uq"'),
      {
        name: "PostgresError",
        code: "23505",
        detail: "Key (credential_id)=(AbCdEf-secret-credential) is duplicated.",
        query: "CREATE UNIQUE INDEX …",
        parameters: ["AbCdEf-secret-credential"],
      },
    );
    for (const e of [err, new Error("Failed query: x\nparams: AbCdEf-secret", { cause: err })]) {
      const line = migrationFailure(e);
      expect(line).toContain("PostgresError 23505");
      expect(line).toContain("passkeys_credential_id_uq");
      expect(line).not.toContain("AbCdEf");
    }
  });

  it("keeps the instructions for a missing extension whole", () => {
    const err = new MissingExtensionError(["postgis"]);
    expect(migrationFailure(err)).toBe(err.message);
  });
});

/** A server that refuses the connection the way Postgres does, with a `detail` that quotes a row's value. */
async function refusingPostgres(): Promise<{ port: number; close: () => void }> {
  const fields = [
    "SERROR",
    "C23505",
    'Mcould not create unique index "passkeys_credential_id_uq"',
    "DKey (credential_id)=(AbCdEf-secret-credential) is duplicated.",
  ];
  const body = Buffer.from(`${fields.join("\0")}\0\0`);
  const head = Buffer.alloc(5);
  head.write("E");
  head.writeInt32BE(body.length + 4, 1);
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", () => socket.end(Buffer.concat([head, body])));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

describe("[P5-14] the migrate command itself", () => {
  it("prints that one line when a migration fails, never the raw error", async () => {
    const pg = await refusingPostgres();
    try {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "src/server/db/migrate.ts", "--url-stdin"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let out = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stdin.end(`postgres://moz:hunter2@127.0.0.1:${String(pg.port)}/moz\n`);
      const [code] = (await once(child, "close")) as [number | null];
      expect(out.trim()).toBe(
        '[db] migration failed: PostgresError 23505: could not create unique index "passkeys_credential_id_uq"',
      );
      expect(code).toBe(1);
    } finally {
      pg.close();
    }
  }, 30_000);
});
