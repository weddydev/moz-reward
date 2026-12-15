import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import nextConfig from "../../next.config";
import { expect, test } from "./support/test";

/**
 * P5-08 step E (production build): the demo shops' covers as the image optimiser serves them (DESIGN §12: AVIF/WebP,
 * cover ≤ 120 KB). Every cover at every width a cover's `srcset` lists (`deviceSizes`), for an AVIF browser and a
 * WebP-only one. The bytes go to `.artifacts/images/served.json` for the audit table (`docs/plans/p5-08.md` §9).
 */
const COVER_MAX_BYTES = 120 * 1024;
const COVERS = readdirSync(path.join(__dirname, "../../public/demo/shops"))
  .filter((f) => f.endsWith("-cover.jpg"))
  .sort();
const WIDTHS = nextConfig.images?.deviceSizes ?? [];
const ACCEPT = {
  avif: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  webp: "image/webp,image/apng,image/*,*/*;q=0.8",
} as const;

test("[P5-08] demo covers are served as AVIF or WebP, each ≤ 120 KB at every srcset width", async ({
  request,
}, info) => {
  test.skip(info.project.name !== "chromium", "server-side bytes: the same for every browser");
  expect(COVERS.length).toBeGreaterThan(0);
  expect(WIDTHS.length).toBeGreaterThan(0);
  const served: { file: string; width: number; format: string; bytes: number }[] = [];
  for (const file of COVERS) {
    for (const width of WIDTHS) {
      for (const [format, accept] of Object.entries(ACCEPT)) {
        const url = `/_next/image?url=${encodeURIComponent(`/demo/shops/${file}`)}&w=${String(width)}&q=75`;
        const res = await request.get(url, { headers: { accept } });
        const what = `${file} w=${String(width)} ${format}`;
        expect(res.status(), what).toBe(200);
        expect(res.headers()["content-type"], what).toBe(`image/${format}`);
        const bytes = (await res.body()).length;
        expect(bytes, what).toBeLessThanOrEqual(COVER_MAX_BYTES);
        served.push({ file, width, format, bytes });
      }
    }
  }
  const dir = path.join(process.cwd(), ".artifacts", "images");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "served.json"), `${JSON.stringify(served, null, 2)}\n`);
});
