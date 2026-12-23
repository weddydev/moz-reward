import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { POST as confirmRoute } from "@/app/api/sign-in/confirm/route";
import { newId } from "@/lib/id";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import { testOwnerDb as db } from "@/server/db/client";
import { verifications } from "@/server/db/schema";
import type * as AuthLimit from "@/server/security/auth-limit";
import { ipKey, limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { confirmSignInLink, testEmail } from "../fixtures/auth";
import { makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { chunkedBody } from "../support/chunked-body";
import { firstLink, latestEmailTo } from "../support/mailpit";

// The blanket auth limit is real everywhere except where a test sets an outcome (busy / Redis down).
// `deps` runs the real limiter on a test's own bucket (the test env has no trusted proxy, so no per-IP limit).
const limitState = vi.hoisted(() => ({
  outcome: null as null | 429 | 503,
  deps: undefined as AuthLimit.AuthLimitDeps | undefined,
}));
vi.mock("@/server/security/auth-limit", async (actual) => {
  const real = await actual<typeof AuthLimit>();
  return {
    ...real,
    authRequestLimit: (...args: Parameters<typeof real.authRequestLimit>) =>
      limitState.outcome === null
        ? real.authRequestLimit(args[0], args[1], limitState.deps ?? args[2])
        : Promise.resolve(
            Response.json({}, { status: limitState.outcome, headers: { "Retry-After": "42" } }),
          ),
  };
});

const ORIGIN = "http://localhost:3000";

/** Through our /api/auth route, as the browser does. */
async function emailedLink(email: string, callbackURL = "/wallet"): Promise<string> {
  const res = await authRoute.POST(
    new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "x-turnstile-token": TURNSTILE_BYPASS_TOKEN,
      },
      body: JSON.stringify({ email, callbackURL, errorCallbackURL: "/sign-in/link-expired" }),
    }),
  );
  expect(res.status).toBe(200);
  return firstLink((await latestEmailTo(email)).text) ?? "";
}

const pendingTokens = async (): Promise<number> =>
  (await db().select().from(verifications)).filter((v) => v.identifier.startsWith("magic-link"))
    .length;
const hasSessionCookie = (res: Response): boolean =>
  res.headers.getSetCookie().some((c) => c.includes("session_token="));

describe("[P0-19] sign-in link: GET never consumes, POST confirms once (AC3)", () => {
  it("the email links to our confirm page with only a token and a safe return path", async () => {
    const link = new URL(await emailedLink(testEmail("confirm-shape"), "/me/security"));
    expect(`${link.origin}${link.pathname}`).toBe(`${ORIGIN}/sign-in/confirm`);
    expect([...link.searchParams.keys()].sort()).toEqual(["returnTo", "token"]);
    expect(link.searchParams.get("returnTo")).toBe("/me/security");
    // The default destination is implied, not spelled out.
    const plain = new URL(await emailedLink(testEmail("confirm-default")));
    expect([...plain.searchParams.keys()]).toEqual(["token"]);
  });

  it("mail-scanner simulation: GETs of the library's verify URL are 404 and consume nothing; the click signs in once", async () => {
    const link = await emailedLink(testEmail("scanner"));
    const token = new URL(link).searchParams.get("token") ?? "";
    const before = await pendingTokens();

    // What a scanner could try: the old library URL, with and without a callback.
    for (const q of [`token=${token}`, `token=${token}&callbackURL=%2Fwallet`]) {
      const res = await authRoute.GET(new Request(`${ORIGIN}/api/auth/magic-link/verify?${q}`));
      expect(res.status).toBe(404);
      expect(hasSessionCookie(res)).toBe(false);
    }
    expect(await pendingTokens()).toBe(before);

    const click = await confirmSignInLink(link);
    expect(click.status).toBe(303);
    expect(click.headers.get("location")).toBe(`${ORIGIN}/wallet`);
    expect(hasSessionCookie(click)).toBe(true);
    expect(click.headers.get("cache-control")).toBe("no-store");
    expect(await pendingTokens()).toBe(before - 1);

    const again = await confirmSignInLink(link);
    expect(again.headers.get("location")).toMatch(/\/sign-in\/link-expired\?error=/);
    expect(hasSessionCookie(again)).toBe(false);
  });

  it("a cross-site POST is refused and leaves the token usable", async () => {
    const link = await emailedLink(testEmail("csrf"));
    const forged = await confirmSignInLink(link, { origin: "https://evil.example" });
    expect(forged.status).toBe(403);
    expect(hasSessionCookie(forged)).toBe(false);
    expect((await confirmSignInLink(link)).headers.get("location")).toBe(`${ORIGIN}/wallet`);
  });

  it("an open-redirect return path falls back to the wallet", async () => {
    const link = new URL(await emailedLink(testEmail("redirect")));
    link.searchParams.set("returnTo", "//evil.example/x");
    const res = await confirmSignInLink(link.toString());
    expect(res.headers.get("location")).toBe(`${ORIGIN}/wallet`);
  });

  it("a missing or malformed token goes to the expired page without a lookup or a cookie", async () => {
    for (const bad of ["", "short", "a".repeat(300), "<script>alert(1)</script>xxxxxxxx"]) {
      const res = await confirmSignInLink(
        `${ORIGIN}/sign-in/confirm?token=${encodeURIComponent(bad)}`,
      );
      expect(res.status, bad).toBe(303);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/sign-in/link-expired`);
      expect(hasSessionCookie(res)).toBe(false);
    }
  });

  it("a link issued before the account became staff lands on the staff explanation", async () => {
    const user = await makeUser({ email: testEmail("confirm-promoted"), password: null });
    const link = await emailedLink(user.email);
    await makeStaff((await makeShop()).id, user.id, "staff");
    const res = await confirmSignInLink(link);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/sign-in/link-expired?error=FORBIDDEN`);
    expect(hasSessionCookie(res)).toBe(false);
  });

  it("[P2-13] a blocked or erased customer's link lands on the blocked page with no session", async () => {
    for (const column of ["blocked_at", "erased_at"] as const) {
      const user = await makeUser({ email: testEmail(`confirm-${column}`), password: null });
      const link = await emailedLink(user.email);
      await db().execute(sql`UPDATE users SET ${sql.raw(column)} = now() WHERE id = ${user.id}`);
      const res = await confirmSignInLink(link);
      expect(res.headers.get("location"), column).toBe(
        `${ORIGIN}/sign-in/link-expired?error=BLOCKED`,
      );
      expect(hasSessionCookie(res), column).toBe(false);
    }
  });

  it("rate limited or Redis down: back to the confirm page with a retry notice; the token is kept", async () => {
    const link = await emailedLink(testEmail("confirm-busy"), "/me/security");
    const before = await pendingTokens();
    for (const [outcome, retry] of [
      [429, "busy"],
      [503, "unavailable"],
    ] as const) {
      limitState.outcome = outcome;
      try {
        const res = await confirmSignInLink(link);
        expect(res.status).toBe(303);
        expect(res.headers.get("retry-after")).toBe("42");
        const back = new URL(res.headers.get("location") ?? "");
        expect(back.pathname).toBe("/sign-in/confirm");
        expect(back.searchParams.get("retry")).toBe(retry);
        expect(back.searchParams.get("returnTo")).toBe("/me/security");
        expect(back.searchParams.get("token")).toBe(new URL(link).searchParams.get("token"));
      } finally {
        limitState.outcome = null;
      }
    }
    expect(await pendingTokens()).toBe(before);
    expect((await confirmSignInLink(link)).headers.get("location")).toBe(`${ORIGIN}/me/security`);
  });

  it("OAuth errors land on our sign-in page, and the library's /error page is blocked", async () => {
    expect((await authRoute.GET(new Request(`${ORIGIN}/api/auth/error`))).status).toBe(404);
    // A callback with a forged state can't recover an errorCallbackURL: it falls back to onAPIError.errorURL.
    const res = await authRoute.GET(
      new Request(`${ORIGIN}/api/auth/callback/google?state=forged&code=x`),
    );
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location") ?? "");
    expect(`${to.origin}${to.pathname}`).toBe(`${ORIGIN}/sign-in`);
    expect(to.searchParams.get("error")).toBeTruthy();
  });
});

describe("[P5-14] sign-in confirm: limited first, body capped by the route itself (C-231)", () => {
  const EXPIRED = `${ORIGIN}/sign-in/link-expired`;
  /** As the confirm page's plain HTML form sends it. */
  const post = (
    init: { body: string } | ReturnType<typeof chunkedBody>["init"],
    headers: Record<string, string> = {},
  ): Request =>
    new Request(`${ORIGIN}/api/sign-in/confirm`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      ...init,
    });

  /** Runs `fn` with the real limiter on its own bucket of `max`; `hits()` is how much of it was used. */
  async function withBucket(
    max: number,
    fn: (ip: Record<string, string>, hits: () => Promise<number>) => Promise<void>,
  ): Promise<void> {
    const scope = `t-confirm-${newId()}`;
    const part = randomUUID();
    const ip = `2001:db8:${part.slice(0, 4)}:${part.slice(9, 13)}::1`;
    limitState.deps = { trusted: "caddy", scope, spec: { max, windowSec: 60 } };
    try {
      await fn({ "x-forwarded-for": ip }, () => limiterRedis().zcard(limiterKey(ipKey(scope, ip))));
    } finally {
      limitState.deps = undefined;
    }
  }

  it("the page's urlencoded form signs in, and uses exactly one of the allowance", async () => {
    const link = new URL(await emailedLink(testEmail("confirm-one-hit"), "/me/security"));
    const body = new URLSearchParams({
      token: link.searchParams.get("token") ?? "",
      returnTo: "/me/security",
    }).toString();
    await withBucket(5, async (ip, hits) => {
      const res = await confirmRoute(post({ body }, ip));
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/me/security`);
      expect(hasSessionCookie(res)).toBe(true);
      expect(await hits()).toBe(1);
    });
  });

  it("a malformed, missing or over-cap form counts too; once the allowance is used, a real link is asked to retry", async () => {
    const link = await emailedLink(testEmail("confirm-counted"));
    await withBucket(4, async (ip, hits) => {
      const bodies = ["token=short", "", `token=${"a".repeat(300)}`, `token=${"a".repeat(5_000)}`];
      for (const [i, body] of bodies.entries()) {
        const res = await confirmRoute(post({ body }, ip));
        expect([res.status, res.headers.get("location")], body.slice(0, 20)).toEqual([
          303,
          EXPIRED,
        ]);
        expect(await hits()).toBe(i + 1);
      }
      const busy = await confirmSignInLink(link, { headers: ip });
      const back = new URL(busy.headers.get("location") ?? "");
      expect([back.pathname, back.searchParams.get("retry")]).toEqual(["/sign-in/confirm", "busy"]);
      expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(hasSessionCookie(busy)).toBe(false);
    });
    // The token was kept.
    expect((await confirmSignInLink(link)).headers.get("location")).toBe(`${ORIGIN}/wallet`);
  });

  it("a cross-site POST is refused before the limit: another site can't use up a visitor's allowance", async () => {
    await withBucket(4, async (ip, hits) => {
      const res = await confirmRoute(
        post({ body: "token=short" }, { ...ip, origin: "https://evil.example" }),
      );
      expect(res.status).toBe(403);
      expect(await hits()).toBe(0);
    });
  });

  it.each([
    ["a plain request", {}],
    ["a prefetch request", { "next-router-prefetch": "1", purpose: "prefetch" }],
  ])("%s over the cap is refused without being read whole", async (_name, extra) => {
    const token = new URL(await emailedLink(testEmail("confirm-cap"))).searchParams.get("token");
    const before = await pendingTokens();
    const prefix = `token=${token ?? ""}&returnTo=/`;

    const declared = chunkedBody(1024 * 1024, { prefix });
    const one = await confirmRoute(
      post(declared.init, { ...extra, "content-length": String(1024 * 1024) }),
    );
    expect([one.status, one.headers.get("location")]).toEqual([303, EXPIRED]);
    expect(declared.sent()).toBe(0);

    for (const headers of [{}, { "content-length": "10" }]) {
      const chunked = chunkedBody(1024 * 1024, { prefix });
      const res = await confirmRoute(post(chunked.init, { ...extra, ...headers }));
      expect([res.status, res.headers.get("location")]).toEqual([303, EXPIRED]);
      expect(hasSessionCookie(res)).toBe(false);
      expect(chunked.sent()).toBeLessThanOrEqual(5 * 1024);
      expect(chunked.cancelled()).toBe(true);
    }
    expect(await pendingTokens()).toBe(before);
  });
});
