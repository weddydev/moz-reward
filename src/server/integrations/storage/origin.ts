import "server-only";

/**
 * The origin a browser PUTs presigned uploads to (P2-05, CSP `connect-src`). Pure, no SDK import, so the proxy
 * can use it. Path-style (MinIO): the endpoint's origin. Virtual-hosted (R2's default): `<bucket>.<endpoint host>`,
 * as the S3 client builds it. `tests/integration/uploads-presign.test.ts` checks it against a real presigned URL.
 */
export function presignOrigin(input: {
  endpoint: string | undefined;
  bucket: string | undefined;
  pathStyle: boolean;
}): string | undefined {
  if (!input.endpoint || !input.bucket) return undefined;
  const url = new URL(input.endpoint);
  if (!input.pathStyle) url.hostname = `${input.bucket}.${url.hostname}`;
  return url.origin;
}
