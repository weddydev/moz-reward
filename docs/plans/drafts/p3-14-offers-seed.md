# P3-14 step B — parked offers seed draft (7 Dec 2026)

Not compiled. Waits for the human/security decision (AUTOPILOT_REPORT lane A "Parked"): moz_worker lost INSERT on offers in 0103 (C-301).

```ts
/** One banner per demo shop: its cover photo, cropped 16:9 (the offer banner shape) and stored like the job's. */
const DEMO_BANNER_IDS: Readonly<Record<ShopKey, string>> = {
  brew: "0199d3e0-0000-7000-8000-000000000051",
  patel: "0199d3e0-0000-7000-8000-000000000052",
  glow: "0199d3e0-0000-7000-8000-000000000053",
  bake: "0199d3e0-0000-7000-8000-000000000054",
  pedal: "0199d3e0-0000-7000-8000-000000000055",
};

type DemoOffer = {
  id: string;
  shop: ShopKey;
  kind: "shop" | "daily_drop";
  title: string;
  description: string;
  terms: string | null;
  audience: "all" | "members" | "segment" | "private";
  segment?: OfferSegment;
  ageRestricted?: boolean;
  stockLimit?: number;
  /** A shop offer started this long ago; a Drop starts at the seed (today's, to the next UK midnight). */
  startedHoursAgo: number;
  endsInHours: number;
};

/**
 * Offers of every kind and audience (the Molten reference's where it has them). No Drop at Brew & Bloom: Demo 4's
 * owner creates today's there (one per shop per UK day).
 */
export const DEMO_OFFERS: readonly DemoOffer[] = [
  {
    id: "0199d3e0-0000-7000-8000-000000000041",
    shop: "brew",
    kind: "shop",
    title: "2-for-1 flat whites",
    description: "Bring a friend: two flat whites for the price of one, weekdays until 5pm.",
    terms: "Weekdays until 17:00. One per visit.",
    audience: "all",
    startedHoursAgo: 24,
    endsInHours: 7 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000042",
    shop: "brew",
    kind: "shop",
    title: "Free pastry with weekday brunch",
    description: "Members get a free pastry with any brunch plate, Monday to Friday.",
    terms: null,
    audience: "members",
    startedHoursAgo: 48,
    endsInHours: 12 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000043",
    shop: "brew",
    kind: "shop",
    title: "A thank-you flat white",
    description: "Thanks for being a regular. Your next flat white is on us.",
    terms: "One per person.",
    audience: "private",
    startedHoursAgo: 24,
    endsInHours: 13 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000044",
    shop: "bake",
    kind: "daily_drop",
    title: "Half-price sourdough loaves",
    description: "Today only: every sourdough loaf half price, while they last.",
    terms: null,
    audience: "all",
    stockLimit: 20,
    startedHoursAgo: 0,
    endsInHours: 0,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000045",
    shop: "bake",
    kind: "shop",
    title: "Six cupcakes for the price of five",
    description: "Any box of six cupcakes for the price of five.",
    terms: null,
    audience: "all",
    startedHoursAgo: 3 * 24,
    endsInHours: 5,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000046",
    shop: "pedal",
    kind: "shop",
    title: "Free safety check for regulars",
    description: "Our most loyal riders get a free 15-minute safety check with any service.",
    terms: null,
    audience: "segment",
    segment: "top",
    startedHoursAgo: 24,
    endsInHours: 14 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000047",
    shop: "pedal",
    kind: "shop",
    title: "10% off commuter bikes",
    description: "10% off every commuter bike in the shop this fortnight.",
    terms: "Not with other offers.",
    audience: "all",
    startedHoursAgo: 4 * 24,
    endsInHours: 10 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000048",
    shop: "patel",
    kind: "shop",
    title: "£2 off craft beer 4-packs",
    description: "£2 off any 4-pack of craft beer this week.",
    terms: "18+ only. We may ask for ID. One per visit.",
    audience: "all",
    ageRestricted: true,
    startedHoursAgo: 24,
    endsInHours: 6 * 24,
  },
  {
    id: "0199d3e0-0000-7000-8000-000000000049",
    shop: "glow",
    kind: "shop",
    title: "20% off brow shaping",
    description: "20% off brow shaping and tinting, Tuesday to Thursday.",
    terms: null,
    audience: "all",
    startedHoursAgo: 6 * 24,
    endsInHours: 2 * 24,
  },
];


/** The cover photos are 800 px wide: no upscaling. */
const BANNER_WIDTHS = [640, 800] as const;

type RenderedBanner = {
  size: number;
  variants: Array<{ format: "avif" | "webp"; width: number; height: number; body: Buffer; hash: string }>;
};

/** Rendered once per process (the same photo every run). */
const rendered = new Map<string, Promise<RenderedBanner>>();

async function renderBanner(coverUrl: string): Promise<RenderedBanner> {
  const { default: sharp } = await import("sharp");
  // `public/` is in the image beside the CLIs (/app/public) and at the repo root locally.
  const src = await readFile(path.join(process.cwd(), "public", coverUrl));
  const variants: RenderedBanner["variants"] = [];
  for (const width of BANNER_WIDTHS) {
    const height = Math.round((width * 9) / 16);
    const base = sharp(src).resize(width, height, { fit: "cover", position: "centre" });
    for (const format of ["avif", "webp"] as const) {
      const body =
        format === "avif"
          ? await base.clone().avif({ quality: 55 }).toBuffer()
          : await base.clone().webp({ quality: 80 }).toBuffer();
      variants.push({ format, width, height, body, hash: sha256(body).slice(0, 16) });
    }
  }
  return { size: src.length, variants };
}

/**
 * The shop's demo banner: a ready, attached `offer_banner` upload (so the offers guard accepts it and the sweep keeps
 * it) whose files are stored where the image job puts them (`public/shops/<shop>/<upload>/`). Files go up only with a
 * new row; `--reset` removes them with the shop's files (C-99).
 */
async function seedBanner(tx: SeedTx, key: ShopKey, shop: EngagementShop): Promise<string> {
  const id = DEMO_BANNER_IDS[key];
  const [existing] = await tx.select({ id: uploads.id }).from(uploads).where(eq(uploads.id, id));
  if (existing) return id;
  let pending = rendered.get(shop.coverUrl);
  if (!pending) {
    pending = renderBanner(shop.coverUrl);
    rendered.set(shop.coverUrl, pending);
  }
  const banner = await pending;
  const prefix = `public/shops/${shop.id}/${id}/`;
  const variants: UploadVariant[] = banner.variants.map((v) => ({
    format: v.format,
    width: v.width,
    height: v.height,
    key: `${prefix}${v.hash}-${String(v.width)}.${v.format}`,
  }));
  for (const [i, v] of banner.variants.entries()) {
    const out = variants[i];
    if (out) await storage.put(out.key, v.body, `image/${v.format}`);
  }
  const at = new Date();
  await tx.insert(uploads).values({
    id,
    shopId: shop.id,
    purpose: "offer_banner",
    contentType: "image/jpeg",
    size: banner.size,
    status: "ready",
    expiresAt: at,
    etag: `"demo-${sha256(shop.coverUrl).slice(0, 16)}"`,
    submittedAt: at,
    processedAt: at,
    attachedAt: at,
    variants,
  });
  return id;
}


async function seedOffers(tx: SeedTx, ctx: EngagementContext, result: EngagementResult): Promise<void> {
  const now = ctx.now;
  for (const o of DEMO_OFFERS) {
    const shop = ctx.shops[o.shop];
    const [exists] = await tx.select({ id: offers.id }).from(offers).where(eq(offers.id, o.id));
    if (exists) continue;
    const bannerUploadId = await seedBanner(tx, o.shop, shop);
    const startsAt =
      o.kind === "daily_drop" ? now : new Date(now.getTime() - o.startedHoursAgo * HOUR_MS);
    const endsAt =
      o.kind === "daily_drop" ? dropEndsAt(startsAt) : new Date(now.getTime() + o.endsInHours * HOUR_MS);
    const rows = await tx
      .insert(offers)
      .values({
        id: o.id,
        shopId: shop.id,
        kind: o.kind,
        status: "live",
        title: o.title,
        description: o.description,
        terms: o.terms,
        bannerUploadId,
        startsAt,
        endsAt,
        audience: o.audience,
        audienceSegment: o.segment ?? null,
        ageRestricted: o.ageRestricted ?? false,
        stockLimit: o.stockLimit ?? null,
        // Only Brew & Bloom has a demo owner; the other shops' offers have no author (as after an erasure).
        createdBy: o.shop === "brew" ? ctx.ownerId : null,
        createdAt: startsAt,
      })
      .onConflictDoNothing({ target: offers.id })
      .returning({ id: offers.id });
    result.offers += rows.length;
    if (rows.length === 0 || o.audience !== "private") continue;
    // The customer's private offer, as P3-06's send job leaves it: the target asked for, the one recipient.
    const [own] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, ctx.customerId),
          eq(memberships.shopId, shop.id),
          isNull(memberships.leftAt),
        ),
      );
    if (!own) continue;
    await tx
      .insert(privateOfferTargets)
      .values({ offerId: o.id, shopId: shop.id, membershipId: own.id, createdAt: startsAt });
    await tx
      .insert(privateOffers)
      .values({ offerId: o.id, shopId: shop.id, membershipId: own.id, createdAt: startsAt });
  }
}

```
