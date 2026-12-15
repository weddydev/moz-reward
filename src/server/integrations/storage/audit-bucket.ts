import "server-only";
import { createHash } from "node:crypto";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { env } from "@/server/env";

/**
 * P5-07 step C (SECURITY §12; plan row 8, MED-6/MED-7): the write-once audit bucket. Cloudflare R2 with a bucket lock
 * rule on staging/production (H-103), MinIO with object lock and a bucket default retention locally and in CI
 * (infra/docker-compose.dev.yml). Its own bucket and bucket-scoped token, held by the worker only. The interface has
 * no delete: the export only ever writes an object that doesn't exist yet (`If-None-Match: *`), reads and lists.
 */
export interface AuditBucket {
  /** Writes `body` at `key` unless an object is already there: "created", or "exists" (HTTP 412). */
  putIfAbsent(key: string, body: Buffer): Promise<"created" | "exists">;
  get(key: string): Promise<Buffer | null>;
  /** Every key under `prefix` (which ends in `/`), in key order. */
  listAll(prefix: string): Promise<string[]>;
}

const TIMEOUT_MS = 15_000;
/** The local/test bucket (MinIO, created with object lock by the compose healthcheck). */
export const LOCAL_AUDIT_BUCKET = "moz-audit";
const KEY = /^audit\/[0-9a-f-]{36}\/(?:\d{4}\/\d{2}\/\d{2}\/\d{2}\.ndjson)?$/;

function settings(): {
  bucket: string | undefined;
  endpoint: string | undefined;
  keyId: string | undefined;
  secret: string | undefined;
} {
  const e = env();
  const local = e.APP_ENV === "local" || e.APP_ENV === "test";
  return {
    endpoint: e.S3_ENDPOINT,
    bucket: e.AUDIT_S3_BUCKET ?? (local ? LOCAL_AUDIT_BUCKET : undefined),
    // Outside local/test only the bucket's own token (env refuses the bucket without it).
    keyId: e.AUDIT_S3_ACCESS_KEY_ID ?? (local ? e.S3_ACCESS_KEY_ID : undefined),
    secret: e.AUDIT_S3_SECRET_ACCESS_KEY ?? (local ? e.S3_SECRET_ACCESS_KEY : undefined),
  };
}

/** Whether this environment has the audit bucket (staging before H-103 has not: the export skips, logged). */
export function auditBucketConfigured(): boolean {
  const s = settings();
  return Boolean(s.bucket && s.endpoint && s.keyId && s.secret);
}

let cached: { client: S3Client; bucket: string } | undefined;

function client(): { client: S3Client; bucket: string } {
  if (cached) return cached;
  const s = settings();
  if (!s.bucket || !s.endpoint || !s.keyId || !s.secret)
    throw new Error("Audit bucket is not configured (AUDIT_S3_BUCKET and its key pair)");
  const e = env();
  cached = {
    bucket: s.bucket,
    client: new S3Client({
      endpoint: s.endpoint,
      region: e.S3_REGION,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
      credentials: { accessKeyId: s.keyId, secretAccessKey: s.secret },
      // Explicit (SECURITY §14), as the uploads client; each PUT carries its own Content-MD5 instead, which an
      // object-locked bucket requires.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
  return cached;
}

function assertKey(key: string): void {
  if (!KEY.test(key)) throw new Error(`invalid audit key: ${JSON.stringify(key)}`);
}

const signal = (): AbortSignal => AbortSignal.timeout(TIMEOUT_MS);

const status = (err: unknown): number | undefined =>
  err instanceof S3ServiceException ? err.$metadata.httpStatusCode : undefined;

export const auditBucket: AuditBucket = {
  async putIfAbsent(key, body) {
    assertKey(key);
    const { client: c, bucket } = client();
    try {
      await c.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: "application/x-ndjson",
          ContentMD5: createHash("md5").update(body).digest("base64"),
          IfNoneMatch: "*",
        }),
        { abortSignal: signal() },
      );
      return "created";
    } catch (err) {
      // 412: the key exists. 409 (ConditionalRequestConflict): a concurrent write to the same key; the caller
      // reads the object either way and compares.
      if (status(err) === 412 || status(err) === 409) return "exists";
      throw err;
    }
  },
  async get(key) {
    assertKey(key);
    const { client: c, bucket } = client();
    try {
      const res = await c.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: signal(),
      });
      return Buffer.from((await res.Body?.transformToByteArray()) ?? []);
    } catch (err) {
      if (err instanceof NoSuchKey || status(err) === 404) return null;
      throw err;
    }
  },
  async listAll(prefix) {
    assertKey(prefix);
    const { client: c, bucket } = client();
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await c.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        { abortSignal: signal() },
      );
      for (const o of page.Contents ?? []) if (o.Key?.startsWith(prefix)) keys.push(o.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
  },
};
