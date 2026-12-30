import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockSellerAction,
  createListingAction,
  deleteListingAction,
  editListingAction,
  markListingSoldAction,
  moreListingsAction,
  nearListingsAction,
  renewListingAction,
  setListingPhoneHiddenAction,
  unblockSellerAction,
} from "@/features/marketplace/actions";
import { reportAction } from "@/features/moderation/report-action";
import { newId } from "@/lib/id";
import { MARKET_UK_ONLY } from "@/lib/marketplace/listing-fields";
import type { Principal } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { listings, memberships } from "@/server/db/schema";
import { env } from "@/server/env";
import type { Result } from "@/server/errors";
import { revealNumberRoute } from "@/server/services/listing-reveal-route";
import {
  issueListingUploadRoute,
  listingUploadStateRoute,
  submitListingUploadRoute,
} from "@/server/services/listing-upload-routes";
import { MARKET_GATES, marketOpenTo } from "@/server/services/marketplace-gate";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * [IC-4] The Market is UK only (docs/plans/countries.md, release 2 step C and M4): two gates. A customer whose current
 * shops are all outside the UK can't look, sell or reveal; what protects them or takes something down stays open.
 */
vi.mock("next/headers", async () => ({
  ...(await vi.importActual("next/headers")),
  headers: () => Promise.resolve(new Headers()),
}));

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const NO_QUERY = { search: null, category: null, cursor: null };
const fields = {
  title: "Road bike",
  description: "Barely used.",
  pricePence: 12_000,
  category: "sports",
  area: "Leeds",
  sellerType: "private",
  phone: "07911 123456",
  photoIds: [],
  rulesAccepted: true,
} as const;

async function customer(...countries: ("GB" | "PK" | "SA")[]) {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  for (const country of countries) await makeMembership(u.id, (await makeShop({ country })).id);
  const principal = await loadPrincipal({
    userId: u.id,
    mfaVerified: false,
    sessionCreatedAt: new Date(),
  });
  return { id: u.id, principal };
}

async function liveListing(sellerId: string): Promise<string> {
  const id = newId();
  await db()
    .insert(listings)
    .values({
      id,
      sellerId,
      status: "active",
      title: "Road bike",
      description: "Steel frame, 56 cm.",
      pricePence: 12_000,
      category: "sports",
      areaLabel: "Leeds",
      sellerType: "private",
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    });
  return id;
}

const origin = (): string => new URL(env().APP_URL).origin;
const post = (path: string, body: unknown): Request =>
  new Request(`${origin()}${path}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

type Answer = { code: string; message: string };
const ofAction = (r: Result<unknown>): Answer =>
  r.ok ? { code: "ok", message: "" } : { code: r.error.code, message: r.error.message };
async function ofRoute(res: Response): Promise<Answer> {
  if (res.ok) return { code: "ok", message: "" };
  const { error } = (await res.json()) as { error: Answer };
  return { code: error.code, message: error.message };
}

const listingId = newId();
const uploadId = newId();
/** Every action and route of the Market, by its name in `MARKET_GATES`. */
const RUN: Readonly<Record<string, () => Promise<Answer>>> = {
  "market.listing.create": async () => ofAction(await createListingAction(fields)),
  "market.listing.edit": async () =>
    ofAction(await editListingAction({ ...fields, listingId, version: 1 })),
  "market.listing.renew": async () => ofAction(await renewListingAction({ listingId })),
  "market.listings.more": async () => ofAction(await moreListingsAction(NO_QUERY)),
  "market.listings.near": async () =>
    ofAction(await nearListingsAction({ ...NO_QUERY, place: "NW1" })),
  "market.reveal": async () =>
    ofRoute(await revealNumberRoute(post("/api/market/reveal", { listingId }))),
  "market.uploads.issue": async () =>
    ofRoute(
      await issueListingUploadRoute(
        post("/api/market/uploads", { contentType: "image/jpeg", size: 1000 }),
      ),
    ),
  "market.uploads.submit": async () =>
    ofRoute(await submitListingUploadRoute(post("/api/market/uploads/submit", { uploadId }))),
  "market.uploads.state": async () =>
    ofRoute(
      await listingUploadStateRoute(
        new Request(`${origin()}/api/market/uploads/state?uploadId=${uploadId}`),
      ),
    ),
  "market.listing.sold": async () => ofAction(await markListingSoldAction({ listingId })),
  "market.listing.delete": async () => ofAction(await deleteListingAction({ listingId })),
  "market.listing.phone_hidden": async () =>
    ofAction(await setListingPhoneHiddenAction({ listingId, hidden: true })),
  "market.seller.block": async () => ofAction(await blockSellerAction({ listingId })),
  "market.seller.unblock": async () =>
    ofAction(await unblockSellerAction({ sellerCode: "zzzzzzzzzzzz" })),
  "moderation.report": async () =>
    ofAction(
      await reportAction({
        kind: "listing",
        targetId: listingId,
        reason: "scam",
        details: "",
        turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
      }),
    ),
};
const REFUSED = { code: "FORBIDDEN", message: MARKET_UK_ONLY };
const names = (gate: "uk_shops" | "any_shop") =>
  Object.entries(MARKET_GATES).flatMap(([name, g]) => (g === gate ? [name] : []));

describe("[IC-4] the Market's two gates", () => {
  let abroad: Principal | null;
  beforeEach(async () => {
    abroad = (await customer("PK")).principal;
  });

  it("[IC-4] the list names every Market action and route in the code, each with its gate", () => {
    const source = [
      "src/features/marketplace/actions.ts",
      "src/server/services/listing-upload-routes.ts",
    ].flatMap((f) => [...readFileSync(f, "utf8").matchAll(/^ {2}name: "([^"]+)"/gm)]);
    expect(source.length).toBeGreaterThanOrEqual(13);
    for (const [, name] of source) expect(Object.keys(MARKET_GATES)).toContain(name);
    expect(names("any_shop").sort()).toEqual([
      "market.listing.delete",
      "market.listing.phone_hidden",
      "market.listing.sold",
      "market.seller.block",
      "market.seller.unblock",
      "market.uploads.preview",
      "moderation.report",
    ]);
  });

  it("[IC-4] shops in Pakistan only: looking, more, near, selling and reveal are refused", async () => {
    for (const name of names("uk_shops")) {
      const run = RUN[name];
      if (!run) throw new Error(`no case for ${name}`);
      expect(await runAsPrincipal(abroad, run), name).toEqual(REFUSED);
    }
  });

  it("[IC-4] shops in Pakistan only: delete, sold, hide, block, unblock and report pass the gate", async () => {
    for (const name of names("any_shop").filter((n) => n !== "market.uploads.preview")) {
      const run = RUN[name];
      if (!run) throw new Error(`no case for ${name}`);
      expect((await runAsPrincipal(abroad, run)).code, name).not.toBe("FORBIDDEN");
    }
  });

  it("[IC-4] they can still delete and mark sold their own listing", async () => {
    const me = await customer("PK");
    const [first, second] = [await liveListing(me.id), await liveListing(me.id)];
    const done = await runAsPrincipal(me.principal, async () => [
      await deleteListingAction({ listingId: first }),
      await markListingSoldAction({ listingId: second }),
    ]);
    expect(done.map((r) => (r.ok ? r.data.status : r.error.code))).toEqual(["ended", "sold"]);
  });

  it("[IC-4] no shop yet, a UK shop beside one abroad, and a signed-out visitor: open", async () => {
    for (const who of [
      (await customer()).principal,
      (await customer("PK", "GB")).principal,
      null,
    ]) {
      expect(await runAsPrincipal(who, RUN["market.listings.more"]!)).toMatchObject({ code: "ok" });
      expect((await runAsPrincipal(who, RUN["market.reveal"]!)).code).toBe(
        who ? "NOT_FOUND" : "UNAUTHENTICATED",
      );
    }
  });

  it("[IC-4] only current shops count: joining a UK shop opens it, leaving it closes it again", async () => {
    const me = await customer("SA");
    const scope = mintCustomerScope({ userId: me.id });
    expect(await marketOpenTo(scope)).toBe(false);
    const uk = await makeMembership(me.id, (await makeShop({ country: "GB" })).id);
    expect(await marketOpenTo(scope)).toBe(true);
    await db().update(memberships).set({ leftAt: new Date() }).where(eq(memberships.id, uk.id));
    expect(await marketOpenTo(scope)).toBe(false);
  });
});
