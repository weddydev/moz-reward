import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * COMPLIANCE §4 row 4-06 (P5-06): no payments in the app; the Market is listing-only (buyer and seller
 * settle face to face). Shop plans and Featured slots are paid off the platform (bank transfer) and only
 * recorded by an admin (P2-09, P3-13), so the admin billing screens are not a payment path. Checked:
 * no payment SDK in `package.json`; no payment provider imported or called anywhere in `src`; the
 * marketplace code and every customer page import no billing, payment, invoice or checkout module.
 */
const ROOT = process.cwd();
const SRC = join(ROOT, "src");

const PAYMENT_SDK =
  /^(@?stripe|@stripe\/|stripe$|@paypal\/|paypal|braintree|@adyen\/|adyen|gocardless|@square\/|square$|squareup|@mollie\/|mollie|@paddle\/|paddle|@lemonsqueezy\/|klarna|@klarna\/|@checkout\.com\/|checkout-sdk|razorpay|@revolut\/|sumup|@sumup\/|worldpay|opayo|sagepay|@google-pay\/|@apple-pay\/)/i;
const PAYMENT_HOST =
  /\b(api\.stripe\.com|js\.stripe\.com|paypal\.com|braintreegateway\.com|adyen\.com|gocardless\.com|squareup\.com|mollie\.com|paddle\.com|klarna\.com|checkout\.com|pay\.google\.com|apple-pay)\b/i;
const BILLING_MODULE = /billing|payment|invoice|checkout|\/plans\b|featured\/actions/i;

const sources = (dir: string): [string, string][] =>
  readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
    .map((f) => `${dir}/${f.split("\\").join("/")}`)
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f))
    .map((f) => [f, readFileSync(join(SRC, f), "utf8")]);

const importsOf = (code: string): string[] =>
  [...code.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)].map((m) => m[1] ?? "");

/** "file → module" for each import matching `bad`. */
export function badImports(files: [string, string][], bad: RegExp): string[] {
  return files.flatMap(([f, code]) =>
    importsOf(code)
      .filter((i) => bad.test(i))
      .map((i) => `${f} → ${i}`),
  );
}

export function paymentDeps(pkg: { dependencies?: object; devDependencies?: object }): string[] {
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) =>
    PAYMENT_SDK.test(d),
  );
}

describe("[P5-06] no payments in the app (COMPLIANCE §4, row 4-06)", () => {
  it("[P5-06] the checks catch a seeded payment path (red first)", () => {
    expect(paymentDeps({ dependencies: { stripe: "1", react: "19" } })).toEqual(["stripe"]);
    expect(paymentDeps({ devDependencies: { "@stripe/stripe-js": "1" } })).toEqual([
      "@stripe/stripe-js",
    ]);
    const seeded: [string, string][] = [
      [
        "features/marketplace/Buy.tsx",
        'import { createInvoice } from "@/server/services/billing";',
      ],
    ];
    expect(badImports(seeded, BILLING_MODULE)).toEqual([
      "features/marketplace/Buy.tsx → @/server/services/billing",
    ]);
    expect(PAYMENT_HOST.test('await fetch("https://api.stripe.com/v1/charges")')).toBe(true);
  });

  it("[P5-06] package.json has no payment SDK", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      dependencies?: object;
      devDependencies?: object;
    };
    expect(Object.keys({ ...pkg.dependencies }).length).toBeGreaterThan(10);
    expect(paymentDeps(pkg)).toEqual([]);
  });

  it("[P5-06] nothing in src imports a payment SDK or calls a payment provider", () => {
    const all = [
      ...sources("app"),
      ...sources("features"),
      ...sources("lib"),
      ...sources("server"),
    ];
    expect(all.length).toBeGreaterThan(500);
    expect(badImports(all, PAYMENT_SDK)).toEqual([]);
    expect(all.filter(([, code]) => PAYMENT_HOST.test(code)).map(([f]) => f)).toEqual([]);
  });

  it("[P5-06] the Market and every customer page import no billing, payment, invoice or checkout module", () => {
    const market = [
      ...sources("features/marketplace"),
      ...sources("app/(customer)/(pages)/market"),
      ...sources("server/services").filter(([f]) => /\/(listing|marketplace)[\w-]*\.ts$/.test(f)),
      ...sources("server/repos").filter(([f]) => /\/(listing|marketplace)[\w-]*\.ts$/.test(f)),
    ];
    for (const must of [
      "features/marketplace/actions.ts",
      "app/(customer)/(pages)/market/page.tsx",
      "server/services/listings.ts",
      "server/services/listing-reveal.ts",
      "server/repos/listings.ts",
    ])
      expect(
        market.map(([f]) => f),
        must,
      ).toContain(must);
    expect(badImports(market, BILLING_MODULE)).toEqual([]);
    expect(
      badImports([...sources("app/(customer)"), ...sources("app/(public)")], BILLING_MODULE),
    ).toEqual([]);
  });
});
