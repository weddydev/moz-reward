import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHOP_TERMS_VERSION } from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import { runAsPrincipal } from "@/server/authz/principal";
import type { Result } from "@/server/errors";
import { fakeEmail } from "@/server/testing/factories";
import { world } from "./harness";

// The feed's actions read the request's headers for the countries that are on (IC-2); there is no request here.
vi.mock("next/headers", async () => ({
  ...(await vi.importActual("next/headers")),
  headers: () => Promise.resolve(new Headers()),
}));

/**
 * W3 test 4 (docs/plans/private-production.md §7): while the site is private, a signed-out caller runs no public
 * action but the ones that say `openWhilePrivate: true`. The actions are found in the source, so a new public one is
 * in this loop, and closed, without an edit here.
 */
const OPEN_WHILE_PRIVATE = [
  "email.weekly-unsubscribe",
  "password-reset.complete",
  "password-reset.request",
  "staff-invite.accept",
  "staff-invite.account",
  "staff-invite.hold",
];

type PublicAction = { file: string; exported: string; name: string };

const SRC = path.resolve("src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ file: path.join(SRC, f), text: readFileSync(path.join(SRC, f), "utf8") }));

const publicActions: PublicAction[] = sources.flatMap(({ file, text }) =>
  text
    .split(/^(?=export const )/m)
    .filter((block) => /^\s+public: true,/m.test(block))
    .map((block) => ({
      file,
      exported: /^export const (\w+) = define(?:Action|Route)\(/.exec(block)?.[1] ?? "?",
      name: /^\s+name: "([^"]+)"/m.exec(block)?.[1] ?? "?",
    })),
);

const callSignedOut = async (a: PublicAction): Promise<Result<unknown>> => {
  const loaded = (await import(a.file)) as Record<
    string,
    (raw: unknown) => Promise<Result<unknown>>
  >;
  const action = loaded[a.exported];
  if (!action) throw new Error(`${a.file}: ${a.exported} is not exported`);
  // No action takes this field, so an open one stops at its schema and writes nothing.
  return runAsPrincipal(null, () => action({ notAField: true }));
};

const codeOf = (r: Result<unknown>): string => (r.ok ? "ok" : r.error.code);

beforeEach(() => {
  vi.stubEnv("SITE_ACCESS", "private");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("[P5-14] W3: public actions while the site is private", () => {
  it("[P5-14] W3: the scan finds every public action by its exported name", () => {
    const lines = sources.reduce(
      (n, s) => n + (s.text.match(/^\s+public: true,/gm)?.length ?? 0),
      0,
    );
    expect(publicActions).toHaveLength(lines);
    expect(publicActions.filter((a) => a.exported === "?" || a.name === "?")).toEqual([]);
    expect(publicActions.map((a) => a.name)).toEqual(expect.arrayContaining(OPEN_WHILE_PRIVATE));
  });

  it.each(publicActions)("[P5-14] W3: $name, signed out", async (a) => {
    const open = OPEN_WHILE_PRIVATE.includes(a.name);
    expect(codeOf(await callSignedOut(a))).toBe(open ? "VALIDATION" : "UNAUTHENTICATED");
    vi.stubEnv("SITE_ACCESS", "open");
    expect(codeOf(await callSignedOut(a))).toBe("VALIDATION");
  });

  it("[P5-14] W3: a signed-in customer still reads the offers feed", async () => {
    const { moreOffersAction } = await import("@/features/offers-feed/actions");
    const w = await world();
    const res = await runAsPrincipal(w.principals.customer, () =>
      moreOffersAction({ search: null, category: null, after: null }),
    );
    expect(res.ok).toBe(true);
  });

  it("[P6-01] a shop applies while the site is private: signed in only, and the same form then arrives", async () => {
    const { submitApplicationAction } = await import("@/features/registration/actions");
    const w = await world();
    const form = {
      submissionId: newId(),
      businessName: "Private Café",
      tradingName: "",
      category: "cafe",
      ownerName: "Private Owner",
      email: fakeEmail("join-private"),
      phone: "07911 123456",
      addressLine1: "1 Test Street",
      addressLine2: "",
      town: "London",
      postcode: "NW1 7JR",
      pin: null,
      googleBusinessLink: "",
      companiesHouseNumber: "",
      plan: "monthly" as const,
      termsAccepted: true,
      termsVersion: SHOP_TERMS_VERSION,
      turnstileToken: TURNSTILE_BYPASS_TOKEN,
    };
    const signedOut = await runAsPrincipal(null, () => submitApplicationAction(form));
    expect(codeOf(signedOut)).toBe("UNAUTHENTICATED");
    const signedIn = await runAsPrincipal(w.principals.customer, () =>
      submitApplicationAction(form),
    );
    expect(signedIn).toEqual({ ok: true, data: { status: "received" } });
  });
});
