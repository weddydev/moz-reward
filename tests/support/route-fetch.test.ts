import { describe, expect, it, vi } from "vitest";
import { retryOnReset } from "../e2e/support/route-fetch";

describe("[P3-14] retryOnReset: one more try when the server reset an idle keep-alive socket (KI-112)", () => {
  it("[P3-14] answers the first try's result without a second call", async () => {
    const send = vi.fn().mockResolvedValue("ok");
    await expect(retryOnReset(send)).resolves.toBe("ok");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("[P3-14] sends once more after a reset socket and answers the second try", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("apiRequestContext.post: read ECONNRESET"))
      .mockResolvedValueOnce("ok");
    await expect(retryOnReset(send)).resolves.toBe("ok");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] retries only once: a second reset fails the call", async () => {
    const send = vi.fn().mockRejectedValue(new Error("socket hang up"));
    await expect(retryOnReset(send)).rejects.toThrow("socket hang up");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("[P3-14] never retries any other error", async () => {
    const send = vi.fn().mockRejectedValue(new Error("Timeout 30000ms exceeded"));
    await expect(retryOnReset(send)).rejects.toThrow("Timeout");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
