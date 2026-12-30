import { createHash } from "node:crypto";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { download } from "./backup-verify";
import { dumpSizeProblem, MAX_DUMP_BYTES, S3_LIMITS } from "./lib/backup-common";

const KEY = "staging/dumps/2026-12-31/moz.dump.gpg";
let dir = "";
let server: Server | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "moz-s3-limits-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

const answering = (ContentLength: number | undefined, body: Readable, sha = "a".repeat(64)) => ({
  send: () => Promise.resolve({ ContentLength, Body: body, Metadata: { sha256: sha } }),
});

describe("[P0-15] backup:verify limits on the bucket (SECURITY §14)", () => {
  it("a dump up to 5 GB passes; a byte more, or no size, is a problem", () => {
    expect(MAX_DUMP_BYTES).toBe(5_000_000_000);
    expect(dumpSizeProblem(KEY, 0)).toBeNull();
    expect(dumpSizeProblem(KEY, MAX_DUMP_BYTES)).toBeNull();
    expect(dumpSizeProblem(KEY, MAX_DUMP_BYTES + 1)).toContain("over the 5000000000 byte limit");
    expect(dumpSizeProblem(KEY, undefined)).toContain("has no size");
  });

  it.each([MAX_DUMP_BYTES + 1, undefined])(
    "refuses a %s byte object before writing anything, and drops the connection",
    async (size) => {
      const body = Readable.from([Buffer.from("x")]);
      const file = path.join(dir, "big");
      await expect(download(answering(size, body) as never, "b", KEY, file)).rejects.toThrow(KEY);
      expect(existsSync(file)).toBe(false);
      expect(body.destroyed).toBe(true);
    },
  );

  it("still downloads a dump within the limit", async () => {
    const data = Buffer.from("dump");
    const sha = createHash("sha256").update(data).digest("hex");
    const file = path.join(dir, "ok");
    const got = await download(answering(4, Readable.from([data]), sha) as never, "b", KEY, file);
    expect(got.size).toBe(4);
    expect(readFileSync(file, "utf8")).toBe("dump");
  });

  it("sets every wait and the attempts itself", () => {
    expect(S3_LIMITS).toEqual({
      maxAttempts: 3,
      requestHandler: {
        connectionTimeout: 10_000,
        requestTimeout: 60_000,
        throwOnRequestTimeout: true,
        socketTimeout: 60_000,
      },
    });
  });

  it.each(["headers", "body"])(
    "gives up on a bucket that hangs before its %s",
    async (at) => {
      const hung = createServer((_req, res) => {
        if (at === "body") {
          res.writeHead(200, { "content-length": "10", "x-amz-meta-sha256": "a".repeat(64) });
          res.write("half");
        }
      });
      server = hung;
      await new Promise<void>((done) => hung.listen(0, "127.0.0.1", done));
      const { port } = hung.address() as { port: number };
      const s3 = new S3Client({
        endpoint: `http://127.0.0.1:${String(port)}`,
        region: "auto",
        forcePathStyle: true,
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
        maxAttempts: 1,
        // The same switches as S3_LIMITS, with short waits.
        requestHandler: { ...S3_LIMITS.requestHandler, requestTimeout: 300, socketTimeout: 300 },
      });
      const run =
        at === "headers"
          ? s3.send(new GetObjectCommand({ Bucket: "b", Key: KEY }))
          : download(s3, "b", KEY, path.join(dir, "hung"));
      await expect(run).rejects.toThrow();
      s3.destroy();
    },
    5_000,
  );
});
