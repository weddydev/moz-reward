import "server-only";
import { listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { reportInput } from "@/lib/moderation/input";
import {
  type AdminScope,
  type CustomerScope,
  customerScopeForDemoSeed,
  moderatorScopeForDemoSeed,
} from "@/server/authz/scope";
import { demoPlay } from "@/server/db/demo-game-plays";
import {
  DEMO_PHOTO_DIR,
  type PhotoSource,
  photosFor,
  readPhotoSources,
} from "@/server/db/demo-photo-sources";
import {
  type DemoPhotoOption,
  DemoPhotoRaced,
  type PhotoJobRunner,
  photoSkipped,
  photoStorageReady,
  uploadListingPhotos,
} from "@/server/db/demo-photos";
import { DEMO_BREW_SHOP_ID, type DemoSeedCustomer } from "@/server/demo-ids";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { type OwnListingRow, readOwnListings } from "@/server/repos/listings";
import { readItem } from "@/server/repos/moderation-queue";
import { confirmAdult } from "@/server/services/age";
import { recordAudit } from "@/server/services/audit";
import {
  loadGameBoard,
  setBoardOptIn,
  startGameSession,
  submitGameScore,
} from "@/server/services/game";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { blockSeller, loadOwnBlocks } from "@/server/services/listing-reads";
import { createListing, editListing } from "@/server/services/listings";
import {
  appealDecision,
  decideItem,
  openOnSight,
  reportContent,
} from "@/server/services/moderation";
import { loadOwnModeration } from "@/server/services/moderation-own";
import type { Database } from "./client";

/**
 * P4-10 D1 (plan `docs/plans/p4-10-steps.md`, security design check 13 Dec): the Market and the weekly Stack the Gold
 * board for the demo. Every write goes through the real services as a demo person (`customerScopeForDemoSeed`) or
 * the demo moderator (`moderatorScopeForDemoSeed`), under RLS and every service rule: the keyword hold, the first
 * listings' review, reports, removal with a reason, the seller's appeal, a buyer's block, the board's opt-in and
 * anti-cheat. Runs only from `runDemoSeed` (behind `assertDemoSeedRuns`: local, test and staging, worker only).
 *
 * Safe to re-run (it runs in the staging release): each step reads the state as its actor first and skips what is
 * done; an expected refusal (a report on a removed listing, a repeat appeal) is skipped, never thrown. Side effects:
 * the moderation notices (in-app and push, never email) and the reporter's `report_received` row, nothing else.
 */

const DEMO_SEED_IP = "127.0.0.1";
type SellerKey = "leo" | "priya" | "jon" | "nadia";

type DemoListing = {
  seller: SellerKey;
  title: string;
  description: string;
  pricePence: number;
  category: string;
  area: string;
  phone: string;
};

/**
 * One listing per default category (PRODUCT §13), plus the vape the keyword list holds. Invented, plain text; the
 * numbers are in Ofcom's London drama range (020 7946 0000–0999), never a real one (the mobile drama range
 * 07700 900xxx fails the listing's phone check).
 */
export const DEMO_LISTINGS: readonly DemoListing[] = [
  {
    seller: "leo",
    title: "Road bike, 54 cm aluminium frame",
    description:
      "Lightweight road bike, 18 gears, new tyres and brake pads this spring. Ridden on weekends only. Collection from Camden.",
    pricePence: 18_000,
    category: "sports",
    area: "Camden, NW1",
    phone: "020 7946 0141",
  },
  {
    seller: "leo",
    title: "Roof bars for a family hatchback",
    description:
      "Pair of locking roof bars with keys, fit most five-door hatchbacks. Used for one summer.",
    pricePence: 4_500,
    category: "vehicles",
    area: "Camden, NW1",
    phone: "020 7946 0141",
  },
  {
    seller: "leo",
    title: "Noise-cancelling wireless headphones",
    description:
      "Over-ear headphones with the case and cable. Battery still lasts a full day. Small scuff on one cup.",
    pricePence: 12_000,
    category: "electronics",
    area: "Camden, NW1",
    phone: "020 7946 0141",
  },
  {
    seller: "priya",
    title: "Solid oak coffee table",
    description:
      "Square oak coffee table with a lower shelf, 90 by 90 cm. A few light marks on the top.",
    pricePence: 6_000,
    category: "home",
    area: "Canary Wharf, E14",
    phone: "020 7946 0142",
  },
  {
    seller: "priya",
    title: "Pushchair with rain cover",
    description:
      "Folding pushchair from birth to 4 years, with rain cover and cup holder. Clean and smoke-free home.",
    pricePence: 9_000,
    category: "kids",
    area: "Canary Wharf, E14",
    phone: "020 7946 0142",
  },
  {
    seller: "priya",
    title: "Twelve classic crime paperbacks",
    description:
      "A bundle of twelve classic detective novels in good condition. Great for holiday reading.",
    pricePence: 1_500,
    category: "books",
    area: "Canary Wharf, E14",
    phone: "020 7946 0142",
  },
  {
    seller: "jon",
    title: "10-inch tablet, 64 GB, Wi-Fi",
    description:
      "Tablet with charger and a folding cover. Screen has no scratches. Reset and ready to use.",
    pricePence: 15_000,
    category: "mobiles",
    area: "Canary Wharf, E14",
    phone: "020 7946 0143",
  },
  {
    seller: "nadia",
    title: "Wool winter coat, size 12",
    description: "Navy wool coat, knee length, worn for one winter. Dry cleaned.",
    pricePence: 4_000,
    category: "fashion",
    area: "Westminster, SW1A",
    phone: "020 7946 0144",
  },
  {
    seller: "nadia",
    title: "Vintage vinyl records, 20 albums",
    description:
      "Twenty albums from the 70s and 80s, sleeves in fair condition, records play well.",
    pricePence: 3_500,
    category: "collectibles",
    area: "Westminster, SW1A",
    phone: "020 7946 0144",
  },
  {
    seller: "nadia",
    title: "Designer handbag, brand new",
    description: "Leather handbag with dust bag and tags. Never used.",
    pricePence: 25_000,
    category: "fashion",
    area: "Westminster, SW1A",
    phone: "020 7946 0144",
  },
  {
    seller: "jon",
    title: "Garden tools bundle",
    description: "Spade, fork, rake and hoe with wooden handles. Used but solid. Collection only.",
    pricePence: 2_500,
    category: "other",
    area: "Canary Wharf, E14",
    phone: "020 7946 0143",
  },
  {
    seller: "jon",
    title: "Disposable vape bundle",
    description: "Ten sealed disposable vapes, mixed flavours.",
    pricePence: 3_000,
    category: "other",
    area: "Canary Wharf, E14",
    phone: "020 7946 0143",
  },
];

/** Left in the queue for the demo: a first listing waiting for review, and the vape the keyword list held. */
const LEFT_PENDING = new Set(["10-inch tablet, 64 GB, Wi-Fi", "Disposable vape bundle"]);
const REMOVED = "Designer handbag, brand new";
const REMOVE_REASON =
  "This looks like a counterfeit designer item, which isn't allowed on the Market.";
const APPEAL_TEXT = "It's genuine: I have the receipt from the shop and can send a photo of it.";
const REPORTED_OPEN = "Garden tools bundle";
/** The sellers' declared birth year and month (the 18+ check, COMPLIANCE §7 / design check LOW 9). */
const SELLER_BORN: Readonly<Record<SellerKey, { year: number; month: number }>> = {
  leo: { year: 1988, month: 4 },
  priya: { year: 1991, month: 9 },
  jon: { year: 1985, month: 1 },
  nadia: { year: 1993, month: 6 },
};
/** This week's Brew & Bloom board: player → the score they aim for (kept under the shop's reward threshold). */
const PLAYERS: ReadonlyArray<readonly [DemoSeedCustomer, number]> = [
  ["leah", 8],
  ["hannah", 6],
  ["zara", 4],
  ["gareth", 3],
];
/** The wall clock must pass each play's game time before it is submitted (anti-cheat), plus this margin. */
const SUBMIT_MARGIN_MS = 250;

export type DemoMarketResult = {
  listings: number;
  listingsSkipped: number;
  approved: number;
  reports: number;
  removed: number;
  appeals: number;
  blocks: number;
  scores: number;
  /** P4-10 D2: product photos put through the pipeline and named by a listing this run. */
  photos: number;
  /** Listings whose photos a refusal (today's upload quota, storage down) left for the next run. */
  photosSkipped: number;
};

const isRefusal = (err: unknown, ...codes: string[]): boolean =>
  err instanceof AppError && codes.includes(err.code);

/** The demo market, as one system audit row per run with the counts (written even when a step fails part-way). */
export async function seedDemoMarket(
  database: Database,
  opts: {
    now?: Date;
    board?: boolean;
    /** P4-10 D2: where the committed photos are (default the seed's own folder); `false` seeds none. */
    photos?: DemoPhotoOption | false;
  } = {},
): Promise<DemoMarketResult> {
  const result: DemoMarketResult = {
    listings: 0,
    listingsSkipped: 0,
    approved: 0,
    reports: 0,
    removed: 0,
    appeals: 0,
    blocks: 0,
    scores: 0,
    photos: 0,
    photosSkipped: 0,
  };
  // The design check's LOW 8: the report's human check, answered here only, inside the guarded run.
  const humanChecked = async () => ({ ok: true }) as const;
  const sellers = {
    leo: customerScopeForDemoSeed("leo"),
    priya: customerScopeForDemoSeed("priya"),
    jon: customerScopeForDemoSeed("jon"),
    nadia: customerScopeForDemoSeed("nadia"),
  } satisfies Record<SellerKey, CustomerScope>;
  const aisha = customerScopeForDemoSeed("aisha");
  const moderator = moderatorScopeForDemoSeed();
  let completed = false;
  try {
    const photos = await photoPlan(opts.photos ?? { dir: DEMO_PHOTO_DIR });
    const own = await listAll(sellers, photos, result);
    await reviewFirstListings(moderator, own, result);
    const handbag = findOwn(own, "nadia", REMOVED);
    const tools = findOwn(own, "jon", REPORTED_OPEN);
    if (handbag) {
      if (await report(aisha, handbag.id, "misleading", humanChecked)) result.reports += 1;
      await removeAndAppeal(moderator, sellers.nadia, handbag.id, result);
    }
    if (tools) {
      if (await report(aisha, tools.id, "scam", humanChecked)) result.reports += 1;
      // Blocking twice changes nothing; counted only when it added the block.
      const blocked = (await loadOwnBlocks(aisha)).length;
      await blockSeller(aisha, { listingId: tools.id });
      if ((await loadOwnBlocks(aisha)).length > blocked) result.blocks += 1;
    }
    if (opts.board ?? true) result.scores = await seedBoard(opts.now ?? new Date());
    completed = true;
  } finally {
    await recordAudit(database, {
      actorId: null,
      actorRole: "system",
      action: "demo.seed_market",
      entity: "marketplace",
      entityId: null,
      meta: { ...result, ...(completed ? {} : { failed: true }) },
      ip: DEMO_SEED_IP,
    });
  }
  return result;
}

type OwnBySeller = Record<SellerKey, OwnListingRow[]>;

/**
 * A demo listing is in place while one with its title is live (active or waiting for review, not expired) or was
 * removed by a moderator (the handbag). One that ended, sold or expired is listed again (final review MEDIUM 2: the
 * sellers outlive `--reset`, so the Market would otherwise empty itself after 30 days).
 */
const inPlace = (l: OwnListingRow, now: number): boolean =>
  l.status === "removed" ||
  ((l.status === "active" || l.status === "pending_review") && l.expiresAt.getTime() > now);

const findOwn = (own: OwnBySeller, seller: SellerKey, title: string): OwnListingRow | undefined =>
  own[seller].find((l) => l.title === title && inPlace(l, Date.now()));

/** The committed photos this run puts on the listings, or null (turned off, no storage here, or none committed). */
type PhotoPlan = { dir: string; sources: PhotoSource[]; runJob?: PhotoJobRunner } | null;

async function photoPlan(opt: DemoPhotoOption | false): Promise<PhotoPlan> {
  if (opt === false) return null;
  const sources = await readPhotoSources(opt.dir);
  if (sources.length === 0) return null;
  if (!photoStorageReady()) {
    console.warn("[db] demo listing photos not seeded: this environment has no object storage");
    return null;
  }
  return { dir: opt.dir, sources, ...(opt.runJob ? { runJob: opt.runJob } : {}) };
}

/**
 * One listing's photos through the pipeline, all or none (D2). A quota or storage refusal, or a worker that took a
 * photo's image job first and hasn't finished it or gave up (security review MEDIUM 2), leaves the listing without photos for
 * the next run, which adds them to it; anything else stops the seed.
 */
async function photosOf(
  scope: CustomerScope,
  plan: PhotoPlan,
  title: string,
  result: DemoMarketResult,
): Promise<string[]> {
  const wanted = plan ? photosFor(plan.sources, title) : [];
  if (!plan || wanted.length === 0) return [];
  try {
    return await uploadListingPhotos(scope, plan.dir, wanted, plan.runJob);
  } catch (err) {
    if (!photoSkipped(err)) throw err;
    result.photosSkipped += 1;
    const why = err instanceof DemoPhotoRaced ? `: ${err.message}` : "";
    console.warn(
      `[db] demo listing "${title}" photos not seeded (${err.code}); the next run adds them${why}`,
    );
    return [];
  }
}

/** The form's fields for a demo listing (create and the photo edit send the same text, so nothing is re-held). */
const formOf = (l: DemoListing) => ({
  title: l.title,
  description: l.description,
  pricePence: l.pricePence,
  category: l.category,
  area: l.area,
  sellerType: "private" as const,
  rulesAccepted: true,
});

/**
 * Each seller's adult check and listings, by title. A listing already there is kept as it is, its photos too (a
 * re-run or a `--reset`, which keeps the sellers, uploads nothing again); one still without photos (seeded before D2,
 * or a refusal last time) gets them through the seller's own edit.
 */
async function listAll(
  sellers: Record<SellerKey, CustomerScope>,
  plan: PhotoPlan,
  result: DemoMarketResult,
): Promise<OwnBySeller> {
  const own = {} as OwnBySeller;
  for (const key of Object.keys(sellers) as SellerKey[]) {
    const scope = sellers[key];
    const age = await confirmAdult(scope, SELLER_BORN[key]);
    if (age.outcome !== "confirmed" && age.outcome !== "already")
      throw new Error(`demo market: seller ${key}'s 18+ check answered ${age.outcome}`);
    const have = await readOwnListings(scope);
    const tried = new Set<string>();
    for (const l of DEMO_LISTINGS.filter((d) => d.seller === key)) {
      if (have.some((h) => h.title === l.title && inPlace(h, Date.now()))) continue;
      tried.add(l.title);
      const photoIds = await photosOf(scope, plan, l.title, result);
      const input = listingInput.parse({
        ...formOf(l),
        phone: l.phone,
        phoneHidden: false,
        photoIds,
      });
      try {
        await createListing(scope, input);
        result.listings += 1;
        result.photos += photoIds.length;
      } catch (err) {
        // postcodes.io down, today's listing allowance used, or the seller's 3 open listings already there (a
        // demo run changed them): the next run adds it, the release goes on. Its photos, never named, are swept.
        if (!isRefusal(err, "UNAVAILABLE", "RATE_LIMITED", "LIMIT_REACHED")) throw err;
        result.listingsSkipped += 1;
        console.warn(
          `[db] demo listing "${l.title}" not seeded (${(err as AppError).code}); the next run adds it`,
        );
      }
    }
    if (plan) await addMissingPhotos(scope, key, plan, tried, result);
    own[key] = await readOwnListings(scope);
  }
  return own;
}

/** The seller's live demo listings still without photos get them (not one already tried this run). */
async function addMissingPhotos(
  scope: CustomerScope,
  key: SellerKey,
  plan: PhotoPlan,
  tried: ReadonlySet<string>,
  result: DemoMarketResult,
): Promise<void> {
  for (const l of await readOwnListings(scope)) {
    if (l.firstPhotoId !== null || tried.has(l.title) || l.status === "removed") continue;
    if (!inPlace(l, Date.now())) continue;
    const demo = DEMO_LISTINGS.find((d) => d.seller === key && d.title === l.title);
    if (!demo) continue;
    const photoIds = await photosOf(scope, plan, l.title, result);
    if (photoIds.length === 0) continue;
    try {
      await editListing(
        scope,
        listingEditInput.parse({ ...formOf(demo), photoIds, listingId: l.id, version: l.version }),
      );
      result.photos += photoIds.length;
    } catch (err) {
      // A demo run changed it meanwhile (stale version) or postcodes.io is down: the next run tries again.
      if (!isRefusal(err, "CONFLICT", "UNAVAILABLE")) throw err;
      result.photosSkipped += 1;
      console.warn(
        `[db] demo listing "${l.title}" photos not added (${(err as AppError).code}); the next run adds them`,
      );
    }
  }
}

/** The moderator approves every first listing waiting for review, except the ones the demo shows in the queue. */
async function reviewFirstListings(
  moderator: AdminScope,
  own: OwnBySeller,
  result: DemoMarketResult,
): Promise<void> {
  for (const listing of Object.values(own).flat()) {
    if (listing.status !== "pending_review" || LEFT_PENDING.has(listing.title)) continue;
    if (await decideListing(moderator, listing.id, "approve", null)) result.approved += 1;
  }
}

/** Opens (or reuses) the listing's open item and decides it on the version read. False when nothing was open. */
async function decideListing(
  moderator: AdminScope,
  listingId: string,
  action: "approve" | "remove",
  reason: string | null,
): Promise<string | false> {
  const after: Array<() => unknown> = [];
  // admin-scope: a moderator's decision on one listing through the definers (as the admin action runs it), not a
  // cross-shop read.
  const actionId = await transaction(moderator, async (tx) => {
    let itemId: string;
    try {
      ({ itemId } = await openOnSight(
        moderator,
        { kind: "listing", listingId },
        { tx, ip: DEMO_SEED_IP },
      ));
    } catch (err) {
      if (isRefusal(err, "CONFLICT", "NOT_FOUND")) return false;
      throw err;
    }
    // In this transaction: an item opened just now isn't visible to another one yet.
    const item = await readItem(moderator, tx, itemId);
    if (item?.status !== "open") return false;
    const decided = await decideItem(
      moderator,
      { itemId, action, reason, expectedVersion: item.version },
      {
        tx,
        ip: DEMO_SEED_IP,
        afterCommit: (fn) => after.push(fn),
        bumpFeed: () => bumpMarketFeed(),
      },
    );
    return decided.actionId;
  });
  for (const fn of after) await fn();
  return actionId;
}

/** A buyer's report through the real service; a repeat or a gone listing answers without a new row. */
async function report(
  reporter: CustomerScope,
  listingId: string,
  reason: "misleading" | "scam",
  verify: () => Promise<{ ok: true }>,
): Promise<boolean> {
  const input = reportInput.parse({
    kind: "listing",
    targetId: listingId,
    reason,
    turnstileToken: "demo-seed",
  });
  try {
    const answer = await reportContent(reporter, input, { ip: DEMO_SEED_IP, verify });
    return !answer.repeat;
  } catch (err) {
    if (isRefusal(err, "CONFLICT", "NOT_FOUND", "RATE_LIMITED")) return false;
    throw err;
  }
}

/** The reported handbag is removed with a reason, and its seller appeals (each once). */
async function removeAndAppeal(
  moderator: AdminScope,
  seller: CustomerScope,
  listingId: string,
  result: DemoMarketResult,
): Promise<void> {
  const before = (await loadOwnModeration(seller)).actions.find((a) => a.targetId === listingId);
  let actionId = before?.actionId ?? null;
  if (!actionId) {
    const decided = await decideListing(moderator, listingId, "remove", REMOVE_REASON);
    if (!decided) return;
    actionId = decided;
    result.removed += 1;
  }
  if (before?.appealStatus) return;
  try {
    await appealDecision(seller, { actionId, text: APPEAL_TEXT });
    result.appeals += 1;
  } catch (err) {
    if (!isRefusal(err, "CONFLICT", "RATE_LIMITED")) throw err;
  }
}

/**
 * This London week's Brew & Bloom board: each player opts in (the real toggle, audited), starts a session and,
 * once the wall clock has passed the game's time, submits a play built from that session's own seed. A player
 * already on this week's board is skipped. The target stays under the session's reward threshold, so no gold moves
 * (design check MEDIUM 3); a session that would pay anyway is left unsubmitted.
 */
async function seedBoard(now: Date): Promise<number> {
  const started: Array<{
    scope: CustomerScope;
    sessionId: string;
    play: ReturnType<typeof demoPlay>;
  }> = [];
  for (const [key, aim] of PLAYERS) {
    const scope = customerScopeForDemoSeed(key);
    try {
      const board = await loadGameBoard(scope, DEMO_BREW_SHOP_ID, now);
      if (board.optedIn && board.rows.some((r) => r.mine)) continue;
      await transaction(scope, (tx) => setBoardOptIn(scope, true, tx));
      const s = await transaction(scope, (tx) =>
        startGameSession(scope, { shopId: DEMO_BREW_SHOP_ID, staffShopIds: [] }, tx),
      );
      const target = s.eligible && s.threshold !== null ? Math.min(aim, s.threshold - 1) : aim;
      if (target < 1) continue;
      started.push({ scope, sessionId: s.sessionId, play: demoPlay(s.seed, target) });
    } catch (err) {
      // The game is paused (NOT_FOUND: the whole game is hidden) or off: no board this run, the release goes on.
      if (isRefusal(err, "NOT_FOUND", "UNAVAILABLE", "FORBIDDEN", "PLAN_RESTRICTED")) {
        console.warn(`[db] demo leaderboard not seeded (${(err as AppError).code})`);
        return 0;
      }
      throw err;
    }
  }
  if (started.length === 0) return 0;
  const wait = Math.max(...started.map((s) => s.play.gameMs)) + SUBMIT_MARGIN_MS;
  await new Promise((resolve) => setTimeout(resolve, wait));
  let scored = 0;
  for (const { scope, sessionId, play } of started) {
    const answer = await transaction(scope, (tx) =>
      submitGameScore(
        scope,
        { sessionId, seed: play.seed, score: play.score, drops: play.drops },
        tx,
      ),
    );
    if (answer.status !== "scored")
      throw new Error(`demo leaderboard: a play was ${answer.status}`);
    if (answer.reward === "coming")
      throw new Error("demo leaderboard: a seeded play earned a reward");
    scored += 1;
  }
  return scored;
}
