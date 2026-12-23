import { formatTime } from "@/lib/format-date";
import { type BannerSpec, parseBannerSpec } from "@/lib/offers/banner-spec-base";
import {
  BANNER_TEMPLATES,
  bannerTemplate,
  type BannerTemplateId,
} from "@/lib/offers/banner-templates";
import {
  codePoints,
  dropEndsAt,
  OFFER_LIMITS,
  OFFER_MESSAGES,
  type OfferAudience,
  type OfferKind,
  type OfferPhase,
  type OfferSegment,
} from "@/lib/offers/rules";
import { addDays, shopDate, shopInstant, shopWall } from "@/lib/time";

/**
 * The offer editor's model (P3-04 step D, plan §5): pure and client-safe, so the form, its tests and the pages
 * agree. The page hands the editor plain values (`EditorSource`); the editor keeps a `Draft` of strings while the
 * owner types, and `toOfferFields` turns it into the action's input (the shop's date + time fields become instants). The
 * server repeats every rule (zod, the service with its clock, the database).
 */

/** The Offers page tabs (URL `?tab=`). */
export const OFFER_TABS = ["live", "scheduled", "drafts", "ended"] as const;
export type OfferTab = (typeof OFFER_TABS)[number];

export const OFFER_TAB_LABELS: Readonly<Record<OfferTab, string>> = {
  live: "Live",
  scheduled: "Scheduled",
  drafts: "Drafts",
  ended: "Ended",
};

export const parseOfferTab = (raw: unknown): OfferTab =>
  typeof raw === "string" && (OFFER_TABS as readonly string[]).includes(raw)
    ? (raw as OfferTab)
    : "live";

/** The tab an offer sits under now (a removed offer is with the ended ones). */
export function tabOf(phase: OfferPhase): OfferTab {
  if (phase === "running") return "live";
  if (phase === "scheduled") return "scheduled";
  if (phase === "draft") return "drafts";
  return "ended";
}

export const PHASE_LABELS: Readonly<Record<OfferPhase, string>> = {
  draft: "Draft",
  scheduled: "Scheduled",
  running: "Live",
  ended: "Ended",
  removed: "Removed",
};

/** An instant as the date and 24-hour time the form's fields hold, on the shop's clock (DI-03; UK time without one). */
export function shopFields(at: Date, country?: string): { date: string; time: string } {
  const iso = new Date(shopWall(at.getTime(), country)).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** `shopFields` on UK time (the admin's Featured slots). */
export const londonFields = (at: Date): { date: string; time: string } => shopFields(at);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The instant a date + time names on the shop's clock (in the UK the spring gap moves to 02:00 BST); null when either
 * field is malformed.
 */
export function fromShopFields(date: string, time: string, country?: string): Date | null {
  if (!DATE_RE.test(date) || !TIME_RE.test(time)) return null;
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wall)) return null;
  // `Date.parse` rolls 31 Feb over to March: refuse a date that isn't on the calendar.
  if (new Date(wall).toISOString().slice(0, 10) !== date) return null;
  return new Date(shopInstant(wall, country));
}

/** `fromShopFields` on UK time (the admin's Featured slots). */
export const fromLondonFields = (date: string, time: string): Date | null =>
  fromShopFields(date, time);

/**
 * When a Drop published now ends, on a non-UK shop's clock ("03:00"): a Drop ends at UK midnight at every shop (T-31).
 * Null for a UK shop, whose words say midnight.
 */
export const dropEndTime = (now: Date, country?: string): string | null =>
  country === undefined || country === "GB" ? null : formatTime(dropEndsAt(now), country);

/** Days a new shop offer runs unless the owner changes it. */
export const DEFAULT_OFFER_DAYS = 7;
/** The end time a new shop offer starts with (the shop day's last minute). */
export const DEFAULT_END_TIME = "23:59";

/** The builder's fields as typed (checked by `parseBannerSpec` as typed, by the server's `BANNER_SPEC` when rendered). */
export type BannerSpecDraft = {
  template: BannerTemplateId;
  headline: string;
  subtext: string;
  style: BannerSpec["style"];
  align: BannerSpec["align"];
  colour: string;
};

/** A banner image the offer can name: an uploaded or rendered `offer_banner` upload with its picture. */
export type BannerImage = { uploadId: string; url: string | null };

export type Draft = {
  kind: OfferKind;
  title: string;
  description: string;
  terms: string;
  startNow: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  audience: OfferAudience;
  segment: OfferSegment;
  ageRestricted: boolean;
  claimsPerCustomer: string;
  stockOn: boolean;
  stock: string;
  notify: boolean;
  bannerMode: "template" | "upload";
  spec: BannerSpecDraft;
  /** The headline follows the title until the owner edits it. */
  headlineTouched: boolean;
  /** The own upload (upload mode). */
  upload: BannerImage | null;
  /** The saved instants: sent back untouched while their fields are (the fields hold whole minutes only). */
  saved: { startsAt: string | null; endsAt: string | null };
};

/** What a page hands the editor: an existing offer (edit, Re-post) with its banner, or nothing (new). */
export type EditorSource = {
  kind: OfferKind;
  title: string;
  description: string;
  terms: string | null;
  /** ISO instants. */
  startsAt: string | null;
  endsAt: string | null;
  audience: OfferAudience;
  audienceSegment: OfferSegment | null;
  ageRestricted: boolean;
  claimsPerCustomer: number;
  stockLimit: number | null;
  notify: boolean;
  banner: (BannerImage & { spec: BannerSpec | null }) | null;
};

const FIRST_TEMPLATE = BANNER_TEMPLATES[0];

export function defaultSpec(headline = ""): BannerSpecDraft {
  return {
    template: FIRST_TEMPLATE.id,
    headline,
    subtext: "",
    style: "display",
    align: FIRST_TEMPLATE.align,
    colour: FIRST_TEMPLATE.colours[0]?.id ?? "",
  };
}

/**
 * The template changed: its own text alignment (centred art wants centred text), and the colour kept when the
 * new template has it, else its first colour (every colour of a template passes 4.5:1 on its zone).
 */
export function withTemplate(spec: BannerSpecDraft, template: BannerTemplateId): BannerSpecDraft {
  const t = bannerTemplate(template);
  const colour = t.colours.some((c) => c.id === spec.colour)
    ? spec.colour
    : (t.colours[0]?.id ?? "");
  return { ...spec, template, colour, align: t.align };
}

/** The banner headline the title suggests (the first 60 characters). */
export const headlineFromTitle = (title: string): string =>
  Array.from(title.trim()).slice(0, 60).join("");

export function initialDraft(
  source: EditorSource | null,
  now: Date,
  opts: { kind?: OfferKind; country?: string | undefined; isNew?: boolean } = {},
): Draft {
  const { country } = opts;
  const today = shopDate(now, country);
  const start = source?.startsAt ? shopFields(new Date(source.startsAt), country) : null;
  const end = source?.endsAt ? shopFields(new Date(source.endsAt), country) : null;
  const banner = source?.banner ?? null;
  const spec = banner?.spec
    ? { ...banner.spec }
    : defaultSpec(source ? headlineFromTitle(source.title) : "");
  return {
    kind: source?.kind ?? opts.kind ?? "shop",
    title: source?.title ?? "",
    description: source?.description ?? "",
    terms: source?.terms ?? "",
    startNow: start === null,
    startDate: start?.date ?? today,
    startTime: start?.time ?? shopFields(now, country).time,
    endDate: end?.date ?? addDays(today, DEFAULT_OFFER_DAYS),
    endTime: end?.time ?? DEFAULT_END_TIME,
    audience: source?.audience ?? "all",
    segment: source?.audienceSegment ?? "lapsed",
    ageRestricted: source?.ageRestricted ?? false,
    claimsPerCustomer: String(source?.claimsPerCustomer ?? 1),
    stockOn: source?.stockLimit != null,
    stock: source?.stockLimit != null ? String(source.stockLimit) : "",
    // On for a new offer (a Re-post or a copy is one too); an existing one keeps its own choice (DECISIONS 23 Dec).
    notify: source === null || opts.isNew === true || source.notify,
    bannerMode: banner && !banner.spec ? "upload" : "template",
    spec,
    headlineTouched: banner?.spec != null,
    upload: banner && !banner.spec ? { uploadId: banner.uploadId, url: banner.url } : null,
    saved: { startsAt: source?.startsAt ?? null, endsAt: source?.endsAt ?? null },
  };
}

/** "87 / 300": characters as the server counts them. */
export const counter = (s: string, max: number): string =>
  `${String(codePoints(s.trim()))} / ${String(max)}`;

export type FieldErrors = Partial<Record<string, string>>;

/** The action's fields (everything but shopId, kind, publish, offerId) or the problems the form can see. */
export type OfferFields = {
  title: string;
  description: string;
  terms: string;
  bannerUploadId: string | null;
  startsAt: string;
  endsAt: string | null;
  audience: OfferAudience;
  audienceSegment: OfferSegment | null;
  ageRestricted: boolean;
  claimsPerCustomer: number;
  stockLimit: number | null;
  notify: boolean;
};

const WHOLE = /^\d{1,6}$/;

/** The instant the fields name: the saved one while they still show it, else the typed minute. */
function instantOf(
  date: string,
  time: string,
  saved: string | null,
  country: string | undefined,
): string | null {
  if (saved) {
    const shown = shopFields(new Date(saved), country);
    if (shown.date === date && shown.time === time) return saved;
  }
  return fromShopFields(date, time, country)?.toISOString() ?? null;
}

export function toOfferFields(
  d: Draft,
  bannerUploadId: string | null,
  country?: string,
): { ok: true; fields: OfferFields } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const text = (field: "title" | "description" | "terms", needed?: string): void => {
    const n = codePoints(d[field].trim());
    const max = OFFER_LIMITS[field];
    if (n === 0 && needed) errors[field] = needed;
    else if (n > max) errors[field] = `Use ${String(max)} characters or fewer.`;
  };
  text("title", "Add a title.");
  text("description", "Add a description.");
  text("terms");
  const shop = d.kind === "shop";
  let startsAt = "now";
  let endsAt: string | null = null;
  if (shop) {
    if (!d.startNow) {
      const s = instantOf(d.startDate, d.startTime, d.saved.startsAt, country);
      if (s) startsAt = s;
      else errors["startsAt"] = "Choose a start date and time.";
    }
    endsAt = instantOf(d.endDate, d.endTime, d.saved.endsAt, country);
    if (!endsAt) errors["endsAt"] = "Choose an end date and time.";
  }
  const claims = WHOLE.test(d.claimsPerCustomer) ? Number(d.claimsPerCustomer) : NaN;
  if (!(claims >= 1 && claims <= OFFER_LIMITS.claimsMax)) {
    errors["claimsPerCustomer"] = `Between 1 and ${String(OFFER_LIMITS.claimsMax)}.`;
  }
  let stockLimit: number | null = null;
  if (d.stockOn) {
    const n = WHOLE.test(d.stock) ? Number(d.stock) : NaN;
    if (n >= 1 && n <= OFFER_LIMITS.stockMax) stockLimit = n;
    else errors["stockLimit"] = "Between 1 and 10,000.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      title: d.title,
      description: d.description,
      terms: d.terms,
      bannerUploadId,
      startsAt,
      endsAt,
      audience: d.audience,
      audienceSegment: d.audience === "segment" ? d.segment : null,
      ageRestricted: d.ageRestricted,
      claimsPerCustomer: claims,
      stockLimit,
      notify: d.notify,
    },
  };
}

/** What stops a save before anything is sent: the fields, and for a live offer its banner. Null: nothing. */
export function formProblems(d: Draft, needsBanner: boolean, country?: string): FieldErrors | null {
  const fields = toOfferFields(d, null, country);
  const errors: FieldErrors = fields.ok ? {} : { ...fields.errors };
  if (needsBanner && d.bannerMode === "template") {
    const spec = checkSpec(d.spec);
    if (!spec.ok) Object.assign(errors, spec.errors);
  }
  if (needsBanner && d.bannerMode === "upload" && !d.upload)
    errors["banner"] = OFFER_MESSAGES.bannerNeeded;
  return Object.keys(errors).length > 0 ? errors : null;
}

/**
 * The builder's spec checked like the server checks it, and a key naming exactly that banner (a render is reused
 * while the key is unchanged, so saving twice renders once).
 */
export function checkSpec(
  spec: BannerSpecDraft,
): { ok: true; spec: BannerSpec; key: string } | { ok: false; errors: FieldErrors } {
  const parsed = parseBannerSpec(spec);
  if (parsed.ok) return { ok: true, spec: parsed.spec, key: JSON.stringify(parsed.spec) };
  const errors: FieldErrors = {};
  for (const issue of parsed.issues) errors[issue.field ?? "headline"] ??= issue.message;
  return { ok: false, errors };
}

/** A field error list from a refused action (first message per field). */
export function firstErrors(
  fieldErrors: Record<string, string[] | undefined> | undefined,
): FieldErrors {
  const out: FieldErrors = {};
  for (const [k, v] of Object.entries(fieldErrors ?? {})) if (v?.[0]) out[k] = v[0];
  return out;
}

/** An SVG document as an `<img>` source (never markup in the page: SECURITY §4). */
export const svgDataUri = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
