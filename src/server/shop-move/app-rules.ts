import "server-only";
import { z } from "zod";
import { cleanPersonName } from "@/features/join/profile-input";
import { happyHoursInput } from "@/features/loyalty/happy-hour-input";
import { programmeRulesInput } from "@/features/loyalty/programme-input";
import { createOfferInput } from "@/features/offers/input";
import { applicationInput } from "@/features/registration/input";
import { approveInput } from "@/features/requests/input";
import { quickPicksInput, socialLinksInput } from "@/features/settings/input";
import { suggestionDraftInput } from "@/features/suggestions/input";
import { COUNTRY_CODES } from "@/lib/countries";
import { fromWkbHex } from "@/lib/geo";
import { happyHourProblems } from "@/lib/loyalty/happy-hour";
import { BANNER_SPEC } from "@/lib/offers/banner-spec";
import { normalisePostcode } from "@/lib/postcode";
import { normaliseApplicationEmail, validateApplication } from "@/lib/registration";
import { APPLICATION_LIMITS, type ApplicationInput } from "@/lib/registration-fields";
import {
  type HoursInput,
  normaliseVatNumber,
  validateClosures,
  validateHours,
  validatePin,
  validatePlaceId,
  validateProfile,
  validateQuickPicks,
} from "@/lib/shop-settings";
import { validateSocialLinks } from "@/lib/social-links";
import { parseReceiptData } from "@/server/jobs/receipt-pdf";
import { parseMobile } from "@/server/services/phone";
import { ImportRefused } from "./refusals";
import { badValue } from "./values";
import type { MovedKey } from "./plan";
import type { Row } from "./transform";

/**
 * TEMPORARY (T-34, removed after P6-01). The app's own rules on what people typed (fu-B-p601tool; plan §6, review
 * point 19): a link, a price or a text that the app's forms refuse never reaches production through the import. The
 * validators are the forms' own; a value they would rewrite (spaces, an old spelling) is taken as it is, because it is
 * already stored and shown that way. Works on archived rows whose types `checkValues` has already passed.
 */
type Rule = (row: Row, bad: (column: string) => ImportRefused) => void;
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
const SOME_ID = "00000000-0000-4000-8000-000000000000";
const str = (row: Row, column: string): string => row[column] ?? "";
const parsed = (row: Row, column: string): unknown =>
  row[column] == null ? null : (JSON.parse(row[column]) as unknown);
const num = (row: Row, column: string): number | null =>
  row[column] == null ? null : Number(row[column]);
/** Postgres's text of a moment, as the forms take it. */
const iso = (row: Row, column: string): string | null =>
  row[column] == null ? null : row[column].replace(" ", "T").replace(/\+00$/, "Z");

/** A mobile of any country the app knows, in the spelling it is stored in. */
const isMobile = (phone: string): boolean => {
  const mobile = parseMobile(phone, { defaultCountry: "GB", allowed: COUNTRY_CODES });
  return mobile.ok && mobile.e164 === phone;
};

const shops: Rule = (row, bad) => {
  const profile = validateProfile({
    name: str(row, "name"),
    tradingName: str(row, "tradingName"),
    category: str(row, "category"),
    description: str(row, "description"),
    phone: str(row, "phone"),
  });
  if (!profile.ok) throw bad(profile.field);
  for (const [column, max] of [
    ["addressLine1", APPLICATION_LIMITS.addressLine],
    ["addressLine2", APPLICATION_LIMITS.addressLine],
    ["town", APPLICATION_LIMITS.town],
  ] as const)
    if (str(row, column).length > max) throw bad(column);
  if (row["postcode"] != null && normalisePostcode(row["postcode"]) === null) throw bad("postcode");
  if (row["location"] != null && !validatePin(fromWkbHex(row["location"]), null).ok)
    throw bad("location");
  if (!validatePlaceId(str(row, "googlePlaceId")).ok) throw bad("googlePlaceId");
  if (!normaliseVatNumber(str(row, "vatNumber"), { allowEmpty: true }).ok) throw bad("vatNumber");
  const picks = quickPicksInput.safeParse({ shopId: SOME_ID, picks: parsed(row, "quickPicks") });
  if (!picks.success || !validateQuickPicks(picks.data.picks).ok) throw bad("quickPicks");
  const links = socialLinksInput.safeParse({ shopId: SOME_ID, links: parsed(row, "socialLinks") });
  if (!links.success || !validateSocialLinks(links.data.links as Record<string, string>).ok)
    throw bad("socialLinks");
};

const loyaltyPrograms: Rule = (row, bad) => {
  const reward = z
    .strictObject({ text: z.string().max(200), imageKey: z.string().max(300).optional() })
    .safeParse(parsed(row, "mainReward"));
  // The picture's storage key is its upload's: without one there is nothing it may name.
  if (
    !reward.success ||
    (reward.data.imageKey !== undefined) !== (row["mainRewardUploadId"] != null)
  )
    throw bad("mainReward");
  const { imageKey, ...mainReward } = reward.data;
  if (
    imageKey !== undefined &&
    !imageKey.startsWith(`public/shops/${str(row, "shopId")}/${str(row, "mainRewardUploadId")}/`)
  )
    throw bad("mainReward");
  const rules = programmeRulesInput.safeParse({
    earnMode: str(row, "earnMode"),
    earnRate: num(row, "earnRate"),
    ingotSize: num(row, "ingotSize"),
    mainReward,
    milestones: parsed(row, "milestones"),
    streak: parsed(row, "streak"),
    tiers: parsed(row, "tiers"),
    expiryMonths: num(row, "expiryMonths"),
    rewardValidDays: num(row, "rewardValidDays"),
  });
  if (!rules.success) throw bad(String(rules.error.issues[0]?.path[0] ?? "rules"));
  // Only UK shops move, so hours with a clock are not the source's own (IC-3, security check M4).
  const hours = happyHoursInput.omit({ clock: true }).safeParse(parsed(row, "happyHours"));
  if (!hours.success || happyHourProblems(hours.data.windows).length > 0) throw bad("happyHours");
};

const offers: Rule = (row, bad) => {
  const offer = createOfferInput.safeParse({
    shopId: str(row, "shopId"),
    kind: str(row, "kind"),
    title: str(row, "title"),
    description: str(row, "description"),
    terms: str(row, "terms"),
    bannerUploadId: row["bannerUploadId"] ?? null,
    startsAt: iso(row, "startsAt") ?? "now",
    endsAt: iso(row, "endsAt"),
    audience: str(row, "audience"),
    audienceSegment: row["audienceSegment"] ?? null,
    ageRestricted: row["ageRestricted"] === "true",
    claimsPerCustomer: num(row, "claimsPerCustomer"),
    stockLimit: num(row, "stockLimit"),
    notify: row["notify"] === "true",
    publish: false,
  });
  if (!offer.success) throw bad(String(offer.error.issues[0]?.path[0] ?? "title"));
};

/** The stored form: an empty optional field is null there, and "" in what the form sends. */
const ORIGINALLY_EMPTY = [
  "tradingName",
  "addressLine2",
  "postcode",
  "googleBusinessLink",
  "companiesHouseNumber",
] as const;
const payloadShape = applicationInput.omit({
  submissionId: true,
  country: true,
  termsAccepted: true,
  termsVersion: true,
  turnstileToken: true,
});
const applications: Rule = (row, bad) => {
  const raw = parsed(row, "payload");
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw bad("payload");
  const sent: Record<string, unknown> = { ...raw };
  for (const field of ORIGINALLY_EMPTY) if (sent[field] === null) sent[field] = "";
  const shape = payloadShape.safeParse(sent);
  if (!shape.success) throw bad("payload");
  const input: ApplicationInput = { ...shape.data, termsAccepted: true };
  const checked = validateApplication(input);
  if (!checked.ok || checked.value.email !== row["email"]) throw bad("payload");
  if (checked.value.businessName !== row["businessName"]) throw bad("businessName");
  if (checked.value.plan !== row["plan"]) throw bad("plan");
};

const template = (row: Row, which: "birthday" | "winback", bad: Parameters<Rule>[1]): void => {
  const at = (field: string) => row[`${which}${field}`] ?? null;
  const all = ["Title", "Description", "Terms", "ValidDays"].map(at);
  if (all.every((v) => v === null)) return;
  const [title, description, terms, validDays] = all;
  const draft = suggestionDraftInput.safeParse({
    title,
    description,
    terms: terms ?? "",
    validDays: Number(validDays),
  });
  if (!draft.success) throw bad(`${which}${validDays === null ? "ValidDays" : "Title"}`);
};

const RULES: Partial<Record<MovedKey, Rule>> = {
  users(row, bad) {
    const erased = `erased+${str(row, "id")}@erased.invalid`;
    const email = str(row, "email");
    const fine =
      row["erasedAt"] == null ? normaliseApplicationEmail(email) !== null : email === erased;
    if (!fine) throw bad("email");
  },
  customerProfiles(row, bad) {
    if (!cleanPersonName(str(row, "fullName")).ok) throw bad("fullName");
    // The plain number: sealed only after this.
    const phone = row["phoneEnc"] ?? null;
    if (phone !== null && !isMobile(phone)) throw bad("phoneEnc");
  },
  shops,
  uploads(row, bad) {
    // What a rendered banner says; the picture and its files are `photos.ts`'s.
    const spec = parsed(row, "renderSpec");
    if (spec !== null && !BANNER_SPEC.safeParse(spec).success) throw bad("renderSpec");
  },
  loyaltyPrograms,
  offers,
  applications,
  suggestionSettings(row, bad) {
    template(row, "birthday", bad);
    template(row, "winback", bad);
  },
  pointRequests(row, bad) {
    const award = approveInput.safeParse({
      shopId: SOME_ID,
      requestId: SOME_ID,
      amountPence: num(row, "amountPence"),
      items: parsed(row, "items") ?? undefined,
    });
    if (!award.success) throw bad(String(award.error.issues[0]?.path[0] ?? "items"));
  },
  receipts(row, bad) {
    // The PDF's own check. Only a shop outside the UK has its country on a receipt.
    const data = parseReceiptData(parsed(row, "data"));
    if (data === null || data.country !== undefined) throw bad("data");
  },
  rewards(row, bad) {
    // Copied from the programme when it was unlocked: the programme form's rules for such a text.
    const label = str(row, "label");
    if (label.trim() === "" || label.length > 200 || HIDDEN.test(label)) throw bad("label");
  },
};

/** The rules of one run: rows as they come; opening hours and closed days are checked per shop at the end. */
export function appRules(): {
  rows: (table: MovedKey, rows: readonly Row[]) => void;
  end: () => void;
} {
  const hours = new Map<string, HoursInput[]>();
  const closures = new Map<string, { date: string; note: string | null }[]>();
  const add = <T>(to: Map<string, T[]>, shop: string, one: T): void => {
    to.set(shop, [...(to.get(shop) ?? []), one]);
  };
  return {
    rows(table, rows) {
      const rule = RULES[table];
      for (const row of rows) {
        rule?.(row, (column) => badValue(table, column, row, "the app would refuse this"));
        if (table === "shopHours")
          add(hours, str(row, "shopId"), {
            weekday: Number(row["weekday"]),
            opens: str(row, "opens").slice(0, 5),
            closes: str(row, "closes").slice(0, 5),
          });
        if (table === "shopClosures")
          add(closures, str(row, "shopId"), { date: str(row, "date"), note: row["note"] ?? null });
      }
    },
    end() {
      const bad = (table: string, shop: string) =>
        new ImportRefused(`${table}: the app would refuse these together (shop ${shop})`);
      for (const [shop, rows] of hours) if (!validateHours(rows).ok) throw bad("shopHours", shop);
      // Days that have passed were fine when they were set: "today" is before all of them.
      for (const [shop, rows] of closures)
        if (!validateClosures(rows, "0000-00-00").ok) throw bad("shopClosures", shop);
    },
  };
}
