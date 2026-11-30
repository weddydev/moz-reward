import { describe, expect, it } from "vitest";
import { presignOrigin } from "./origin";

describe("[P2-05] presignOrigin: where the browser PUTs presigned uploads (CSP connect-src)", () => {
  it("path-style (MinIO) is the endpoint's origin", () => {
    expect(
      presignOrigin({
        endpoint: "http://localhost:9000",
        bucket: "moz-rewards-private",
        pathStyle: true,
      }),
    ).toBe("http://localhost:9000");
  });

  it("virtual-hosted (R2) puts the bucket in front of the endpoint host", () => {
    expect(
      presignOrigin({
        endpoint: "https://acct.r2.cloudflarestorage.com",
        bucket: "moz-rewards-private",
        pathStyle: false,
      }),
    ).toBe("https://moz-rewards-private.acct.r2.cloudflarestorage.com");
  });

  it("is undefined when storage isn't configured", () => {
    expect(presignOrigin({ endpoint: undefined, bucket: "b", pathStyle: true })).toBeUndefined();
    expect(
      presignOrigin({ endpoint: "http://x", bucket: undefined, pathStyle: true }),
    ).toBeUndefined();
  });
});
