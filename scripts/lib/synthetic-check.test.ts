import { describe, expect, it } from "vitest";
import {
  basicAuthHeader,
  judgePage,
  type PageAnswer,
  resultLine,
  SYNTHETIC_PAGES,
  type SyntheticPage,
  syntheticBase,
} from "./synthetic-check";

const page = (path: string): SyntheticPage => {
  const p = SYNTHETIC_PAGES.find((x) => x.path === path);
  if (!p) throw new Error(path);
  return p;
};

const answer = (over: Partial<PageAnswer> & { set?: Record<string, string> } = {}): PageAnswer => {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
    "cf-cache-status": "DYNAMIC",
    ...over.set,
  });
  return {
    status: over.status ?? 200,
    headers,
    body: over.body ?? "<html><head><title>Wallet · Moz Rewards</title></head></html>",
  };
};

describe("[P5-12] synthetic checks: the pages and what passes (step D, design check L2)", () => {
  it("[P5-12] covers landing, sign-in, dashboard login anonymously and wallet + offers signed in", () => {
    expect(SYNTHETIC_PAGES.map((p) => [p.path, p.signedIn])).toEqual([
      ["/", false],
      ["/sign-in", false],
      ["/staff/sign-in", false],
      ["/wallet", true],
      ["/offers", true],
    ]);
  });

  it("[P5-12] a signed-in page passes with 200, HTML, its title and a private cache header", () => {
    expect(judgePage(page("/wallet"), answer())).toEqual({ ok: true, detail: "status 200" });
  });

  it("[P5-12] a redirect fails (to sign-in = the session wasn't accepted), naming the path only", () => {
    const r = answer({
      status: 307,
      set: { location: "https://app.mozrewards.com/sign-in?next=%2Fwallet&token=secret" },
    });
    expect(judgePage(page("/wallet"), r)).toEqual({ ok: false, detail: "status 307 to /sign-in" });
    expect(judgePage(page("/"), answer({ status: 503 }))).toEqual({
      ok: false,
      detail: "status 503",
    });
  });

  it("[P5-12] fails a 200 that isn't the page: not HTML, or an error shell without its title", () => {
    expect(
      judgePage(page("/wallet"), answer({ set: { "content-type": "application/json" } })),
    ).toEqual({ ok: false, detail: "not HTML" });
    expect(
      judgePage(page("/wallet"), answer({ body: "<html><title>Something went wrong</title>" })),
    ).toEqual({ ok: false, detail: "page title missing" });
    expect(
      judgePage(page("/offers"), answer({ body: "<title>Offers · Moz Rewards</title>" })),
    ).toEqual({ ok: true, detail: "status 200" });
  });

  it("[P5-12] fails a Cloudflare cache HIT, and a signed-in page that a shared cache could keep", () => {
    expect(judgePage(page("/wallet"), answer({ set: { "cf-cache-status": "HIT" } }))).toEqual({
      ok: false,
      detail: "served from Cloudflare's cache",
    });
    expect(
      judgePage(page("/wallet"), answer({ set: { "cache-control": "public, max-age=60" } })),
    ).toEqual({ ok: false, detail: "signed-in page is cacheable" });
    // Anonymous pages may be cacheable (the landing page), never a HIT.
    const landing = answer({
      set: { "cache-control": "public, max-age=60" },
      body: "<title>Moz Rewards</title>",
    });
    expect(judgePage(page("/"), landing)).toEqual({ ok: true, detail: "status 200" });
  });

  it("[P5-12] fails an anonymous page that hands out a session cookie (a cleared one is fine)", () => {
    const body = "<title>Sign in · Moz Rewards</title>";
    const set = (cookie: string): PageAnswer => {
      const a = answer({ body });
      a.headers.append("set-cookie", cookie);
      return a;
    };
    expect(judgePage(page("/sign-in"), set("__Secure-moz.session_token=abc.def; Path=/"))).toEqual({
      ok: false,
      detail: "anonymous visit got a session cookie",
    });
    expect(judgePage(page("/sign-in"), set("__Secure-moz.session_token=; Max-Age=0"))).toEqual({
      ok: true,
      detail: "status 200",
    });
  });
});

describe("[P5-12] synthetic checks: where the cookie may go (design check L1, M3)", () => {
  it("[P5-12] staging and production use the APP_URL origin, https only, and refuse --base", () => {
    expect(syntheticBase("production", "https://app.mozrewards.com", undefined)).toBe(
      "https://app.mozrewards.com",
    );
    expect(syntheticBase("staging", "https://staging.mozrewards.com/x", undefined)).toBe(
      "https://staging.mozrewards.com",
    );
    expect(() => syntheticBase("production", "http://app.mozrewards.com", undefined)).toThrow(
      /https/,
    );
    expect(() => syntheticBase("staging", "https://s.example", "http://localhost:3100")).toThrow(
      /local and test/,
    );
  });

  it("[P5-12] local and test runs may name a localhost server, nothing else", () => {
    expect(syntheticBase("test", "http://localhost:3000", "http://localhost:3100")).toBe(
      "http://localhost:3100",
    );
    expect(() => syntheticBase("test", "http://localhost:3000", "https://evil.example")).toThrow(
      /localhost/,
    );
    expect(syntheticBase("development", "http://localhost:3000", undefined)).toBe(
      "http://localhost:3000",
    );
  });

  it("[P5-12] basic auth: staging's own user:password only, never on production", () => {
    const value = "synthetic:0123456789abcdefXYZ";
    expect(basicAuthHeader("staging", value)).toBe(
      `Basic ${Buffer.from(value).toString("base64")}`,
    );
    expect(basicAuthHeader("staging", undefined)).toBeNull();
    expect(basicAuthHeader("production", undefined)).toBeNull();
    expect(() => basicAuthHeader("production", value)).toThrow(/never/);
    expect(() => basicAuthHeader("staging", "synthetic:short")).toThrow(/user:password/);
  });

  it("[P5-12] a result line carries the path, verdict, detail and time only", () => {
    expect(
      resultLine({ path: "/wallet", ok: false, detail: "status 307 to /sign-in", ms: 812 }),
    ).toBe("synthetic check: /wallet: FAILED (status 307 to /sign-in, 812 ms)");
  });
});
