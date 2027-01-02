import { expect, testApiHeaders } from "./test";
import type { Page } from "@playwright/test";

/**
 * P2-05: runs the image job for the shop's submitted uploads (`/api/test/process-uploads`: the real job, in-process,
 * since E2E has no worker) and expects every one to come out `ready`.
 */
export async function processUploads(page: Page, shopId: string): Promise<void> {
  // "Processing…" shows as the PUT finishes, a moment before the submit lands: ask until the job finds it.
  let results: { status: string; reason?: string }[] = [];
  // One call runs the whole job (AVIF + WebP encodes) inside the request: under parallel tests a call can take
  // longer than the default 5 s, so the poll waits up to 30 s (KI-123).
  await expect
    .poll(
      async () => {
        const res = await page.request.post("/api/test/process-uploads", {
          data: { shopId },
          headers: testApiHeaders(),
        });
        expect(
          res.ok(),
          `process uploads: ${res.status()} ${res.ok() ? "" : await res.text()}`,
        ).toBe(true);
        ({ results } = (await res.json()) as { results: typeof results });
        return results.length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  expect(results, "every upload processed").toEqual(
    results.map(() => expect.objectContaining({ status: "ready" })),
  );
}
