import { type APIRequestContext } from "@playwright/test";
import { throttleCpu } from "./support/cpu-throttle";
import { expect, test, testApiHeaders } from "./support/test";

async function seedShop(
  request: APIRequestContext,
  name = "Brew & Bloom Café",
): Promise<{ shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name, details: true },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopCode: string };
}

type Row = { ts: number; js: number; post: number };
for (const variant of ["base", "noglow", "nodraw", "still", "norays"] as const) {
  test(`[PD-09] dbg-${variant} full tier @fps`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const { shopCode } = await seedShop(request);
    for (let run = 0; run < 3; run++) {
      const p = await page.context().newPage();
      await p.addInitScript((v: string) => {
        sessionStorage.setItem("moz:tier", "full");
        const w = window as unknown as { __rows: Row[]; __playAt: number | null };
        w.__rows = [];
        w.__playAt = null;
        // The rays and the orbit rings spin while they are still invisible (until 1250 ms).
        const css =
          v === "still"
            ? ".gate-rays,.gate-spin{animation-play-state:paused!important}"
            : v === "norays"
              ? ".gate-rays,.gate-orbits{display:none!important}"
              : "";
        if (css) {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          document.adoptedStyleSheets = [sheet];
        }
        const C = CanvasRenderingContext2D.prototype;
        if (v === "noglow" || v === "nodraw") C.drawImage = () => undefined;
        if (v === "nodraw") C.fillRect = () => undefined;
        const raf = window.requestAnimationFrame.bind(window);
        let js = 0;
        window.requestAnimationFrame = (cb) =>
          raf((ts) => {
            const a = performance.now();
            cb(ts);
            js += performance.now() - a;
          });
        const loop = (ts: number): void => {
          const row = { ts, js: 0, post: 0 };
          w.__rows.push(row);
          js = 0;
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            row.js = js;
            row.post = performance.now() - ts;
          };
          ch.port2.postMessage(0);
          if (ts - (w.__playAt ?? 0) < 1300) raf(loop);
        };
        new MutationObserver(() => {
          const g = document.getElementById("gilded-gate");
          if (w.__playAt !== null || g?.getAttribute("data-state") !== "play") return;
          w.__playAt = performance.now();
          raf(loop);
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
      }, variant);
      if (!process.env.DBG_NOTHROTTLE) await throttleCpu(p, test.info());
      await p.goto(`/s/${shopCode}?src=qr`);
      await p.waitForTimeout(2500);
      const { rows, playAt } = await p.evaluate(() => {
        const w = window as unknown as { __rows: Row[]; __playAt: number | null };
        return { rows: w.__rows, playAt: w.__playAt ?? 0 };
      });
      await p.close();
      const inside = rows.filter((r) => r.ts >= playAt + 300 && r.ts <= playAt + 1250);
      const med = (xs: number[]): string =>
        ([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0).toFixed(1);
      const gaps = inside
        .slice(1)
        .map((r, i) => ({ g: r.ts - (inside[i]?.ts ?? 0), prev: inside[i] }));
      const slow = gaps.filter((x) => x.g > 20);
      const p95 = [...gaps].sort((a, b) => a.g - b.g)[Math.ceil(gaps.length * 0.95) - 1]?.g ?? 0;
      console.warn(
        `DBG ${variant} frames=${String(inside.length)} p95=${p95.toFixed(1)} slow=${String(slow.length)} js=${med(inside.map((r) => r.js))} post=${med(inside.map((r) => r.post))} | ${slow.map((x) => `${((x.prev?.ts ?? 0) - playAt).toFixed(0)}:${x.g.toFixed(0)}(js${(x.prev?.js ?? 0).toFixed(0)},post${(x.prev?.post ?? 0).toFixed(0)})`).join(" ")}`,
      );
    }
  });
}
