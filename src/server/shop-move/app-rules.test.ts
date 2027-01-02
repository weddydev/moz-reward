import { describe, expect, it } from "vitest";
import { appRules } from "./app-rules";
import type { MovedKey } from "./plan";
import type { Row } from "./transform";

/** fu-B-p601tool step D, review point 19: what the app's own forms refuse, the importer refuses too. */
const ID = "01900000-0000-7000-8000-000000000001";
const SHOP = "01900000-0000-7000-8000-000000000002";
const said = (table: MovedKey, ...rows: Row[]): string => {
  try {
    const rules = appRules();
    rules.rows(table, rows);
    rules.end();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

const shop: Row = {
  id: SHOP,
  name: "Brew & Bloom",
  tradingName: null,
  category: "cafe",
  description: "Coffee and cake.",
  phone: "+442079460958",
  addressLine1: "1 High Street",
  addressLine2: null,
  town: "Camden",
  postcode: "NW1 7JR",
  country: "GB",
  // SRID 4326, POINT(-0.1426 51.539)
  location: `0101000020E6100000${point(-0.1426)}${point(51.539)}`,
  googlePlaceId: null,
  vatNumber: null,
  quickPicks: '[{"label": "Flat white", "pricePence": 380}]',
  socialLinks: '{"instagram": "https://www.instagram.com/brewandbloom"}',
};
function point(n: number): string {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(n);
  return b.toString("hex").toUpperCase();
}
const programme: Row = {
  id: ID,
  shopId: SHOP,
  earnMode: "per_visit",
  earnRate: "100",
  ingotSize: "1000",
  mainReward: '{"text": "Free coffee"}',
  mainRewardUploadId: null,
  milestones: '[{"percent": 50, "reward": "Free cookie", "isMystery": false}]',
  streak: '{"bonusGold": 20}',
  tiers: '{"silver": 3, "gold": 10}',
  expiryMonths: null,
  rewardValidDays: "90",
  happyHours: '{"paused": false, "notify": false, "windows": []}',
};
const offer: Row = {
  id: ID,
  shopId: SHOP,
  kind: "shop",
  title: "Free cookie",
  description: "With any hot drink.",
  terms: null,
  bannerUploadId: null,
  startsAt: null,
  endsAt: "2026-12-30 10:00:00.5+00",
  audience: "all",
  audienceSegment: null,
  ageRestricted: "false",
  claimsPerCustomer: "1",
  stockLimit: null,
  notify: "false",
};
const payload = {
  businessName: "Brew & Bloom",
  tradingName: null,
  category: "cafe",
  ownerName: "Ada Lovelace",
  email: "ada@people.invalid",
  phone: "+447911123456",
  addressLine1: "1 High Street",
  addressLine2: null,
  town: "Camden",
  postcode: "NW1 7JR",
  pin: { lng: -0.1426, lat: 51.539 },
  googleBusinessLink: null,
  companiesHouseNumber: null,
  plan: "monthly",
};
const application = (over: object = {}, row: Row = {}): Row => ({
  id: ID,
  country: "GB",
  email: "ada@people.invalid",
  businessName: "Brew & Bloom",
  plan: "monthly",
  payload: JSON.stringify({ ...payload, ...over }),
  ...row,
});
const receipt = (over: object = {}): Row => ({
  id: ID,
  data: JSON.stringify({
    shopName: "Brew & Bloom",
    address: null,
    vatNumber: null,
    requestedAt: "2026-12-01T10:00:00.000Z",
    approvedAt: "2026-12-01T10:01:00.000Z",
    items: ["Flat white"],
    amountPence: 380,
    goldEarned: 100,
    bonusGold: 0,
    staffInitials: "AL",
    ...over,
  }),
});
const hours = (weekday: string, opens: string, closes: string): Row => ({
  id: ID,
  shopId: SHOP,
  weekday,
  opens,
  closes,
});
const templates: Row = {
  shopId: SHOP,
  winbackDays: "60",
  birthdayTitle: null,
  birthdayDescription: null,
  birthdayTerms: null,
  birthdayValidDays: null,
  winbackTitle: "We miss you",
  winbackDescription: "A free tea.",
  winbackTerms: null,
  winbackValidDays: "14",
};
const profile: Row = { userId: ID, fullName: "Zoë O’Brien", phoneEnc: "+447911123456" };

describe("[P6-01] the app's own rules on imported rows", () => {
  it("takes rows the app itself wrote", () => {
    expect(said("shops", shop)).toBe("");
    expect(
      said("shops", {
        ...shop,
        googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
        socialLinks: "{}",
        quickPicks: "[]",
      }),
    ).toBe("");
    // [P5-14] A premium-rate phone saved before the rule moves along: only the next edit refuses it.
    expect(said("shops", { ...shop, phone: "+449098790000" })).toBe("");
    expect(
      said("loyaltyPrograms", programme, { ...programme, streak: null, expiryMonths: "12" }),
    ).toBe("");
    expect(
      said("offers", offer, { ...offer, audience: "segment", audienceSegment: "lapsed" }),
    ).toBe("");
    expect(said("applications", application())).toBe("");
    expect(said("receipts", receipt())).toBe("");
    expect(
      said("shopHours", hours("1", "09:00:00", "12:00:00"), hours("1", "13:00:00", "17:30:00")),
    ).toBe("");
    // A closed day that has passed was fine when it was set.
    expect(
      said("shopClosures", { id: ID, shopId: SHOP, date: "2026-01-01", note: "New Year" }),
    ).toBe("");
    expect(said("suggestionSettings", templates)).toBe("");
    expect(
      said("customerProfiles", profile, { ...profile, phoneEnc: null, fullName: "Former member" }),
    ).toBe("");
    expect(said("users", { id: ID, email: "a@people.invalid", erasedAt: null })).toBe("");
    expect(
      said("users", {
        id: ID,
        email: `erased+${ID}@erased.invalid`,
        erasedAt: "2026-12-01 10:00:00+00",
      }),
    ).toBe("");
    expect(
      said(
        "pointRequests",
        { id: ID, items: '["Tea"]', amountPence: "450" },
        { id: ID, items: null, amountPence: null },
      ),
    ).toBe("");
    expect(said("rewards", { id: ID, label: "Free coffee" })).toBe("");
    // Tables with nothing a person typed have no rule of their own.
    expect(said("plans", { shopId: SHOP })).toBe("");
  });

  it.each<[string, MovedKey, Row[]]>([
    ["shops.name", "shops", [{ ...shop, name: "" }]],
    ["shops.category", "shops", [{ ...shop, category: "casino" }]],
    ["shops.description", "shops", [{ ...shop, description: "x".repeat(501) }]],
    ["shops.phone", "shops", [{ ...shop, phone: "12" }]],
    ["shops.addressLine1", "shops", [{ ...shop, addressLine1: "x".repeat(101) }]],
    ["shops.postcode", "shops", [{ ...shop, postcode: "110001" }]],
    [
      "shops.location",
      "shops",
      [{ ...shop, location: `0101000020E6100000${point(77.2)}${point(28.6)}` }],
    ],
    ["shops.vatNumber", "shops", [{ ...shop, vatNumber: "GB123456789" }]],
    ["shops.googlePlaceId", "shops", [{ ...shop, googlePlaceId: "<script>" }]],
    ["shops.quickPicks", "shops", [{ ...shop, quickPicks: '[{"label": "", "pricePence": 1}]' }]],
    ["shops.quickPicks", "shops", [{ ...shop, quickPicks: '{"label": "x"}' }]],
    [
      "shops.socialLinks",
      "shops",
      [{ ...shop, socialLinks: '{"website": "javascript:alert(1)"}' }],
    ],
    [
      "shops.socialLinks",
      "shops",
      [{ ...shop, socialLinks: '{"instagram": "https://evil.example/x"}' }],
    ],
    [
      "shops.socialLinks",
      "shops",
      [{ ...shop, socialLinks: '{"myspace": "https://myspace.com/x"}' }],
    ],
    [
      "loyaltyPrograms.mainReward",
      "loyaltyPrograms",
      [{ ...programme, mainReward: '{"text": "Free\u202E tea"}' }],
    ],
    [
      "loyaltyPrograms.mainReward",
      "loyaltyPrograms",
      [{ ...programme, mainReward: '{"text": "Tea", "imageKey": "public/x"}' }],
    ],
    [
      "loyaltyPrograms.milestones",
      "loyaltyPrograms",
      [{ ...programme, milestones: '[{"percent": 33, "reward": "Tea", "isMystery": false}]' }],
    ],
    ["loyaltyPrograms.earnRate", "loyaltyPrograms", [{ ...programme, earnRate: "501" }]],
    [
      "loyaltyPrograms.tiers",
      "loyaltyPrograms",
      [{ ...programme, tiers: '{"silver": 9, "gold": 3}' }],
    ],
    [
      "loyaltyPrograms.happyHours",
      "loyaltyPrograms",
      [{ ...programme, happyHours: '{"windows": 1}' }],
    ],
    // [IC-3] The tool moves UK shops only, and their hours carry no clock (security check M4).
    [
      "loyaltyPrograms.happyHours",
      "loyaltyPrograms",
      [
        {
          ...programme,
          happyHours: '{"paused": false, "notify": false, "windows": [], "clock": "SA"}',
        },
      ],
    ],
    [
      "loyaltyPrograms.happyHours",
      "loyaltyPrograms",
      [
        {
          ...programme,
          happyHours: '{"paused": true, "notify": false, "windows": [], "clock": "SA", "on": true}',
        },
      ],
    ],
    ["offers.title", "offers", [{ ...offer, title: "x".repeat(200) }]],
    ["offers.audienceSegment", "offers", [{ ...offer, audienceSegment: "lapsed" }]],
    ["applications.payload", "applications", [application({ ownerName: "www.evil.example" })]],
    [
      "applications.payload",
      "applications",
      [application({ googleBusinessLink: "https://evil.example" })],
    ],
    ["applications.payload", "applications", [application({ extra: 1 })]],
    ["applications.payload", "applications", [application({ email: "someone@else.invalid" })]],
    [
      "applications.businessName",
      "applications",
      [application({}, { businessName: "Another shop" })],
    ],
    ["applications.plan", "applications", [application({}, { plan: "lifetime" })]],
    ["receipts.data", "receipts", [receipt({ items: ["x".repeat(81)] })]],
    ["receipts.data", "receipts", [receipt({ shopName: "x".repeat(301) })]],
    ["receipts.data", "receipts", [receipt({ html: "<b>" })]],
    ["receipts.data", "receipts", [receipt({ country: "SA" })]],
    ["rewards.label", "rewards", [{ id: ID, label: "Free\u202E tea" }]],
    [
      "shopHours",
      "shopHours",
      [hours("1", "09:00:00", "17:00:00"), hours("1", "16:00:00", "18:00:00")],
    ],
    [
      "shopClosures",
      "shopClosures",
      [{ id: ID, shopId: SHOP, date: "2026-01-01", note: "x".repeat(121) }],
    ],
    [
      "suggestionSettings.winback",
      "suggestionSettings",
      [{ ...templates, winbackDescription: null }],
    ],
    ["customerProfiles.fullName", "customerProfiles", [{ ...profile, fullName: "Zo\u202Ee" }]],
    ["customerProfiles.phoneEnc", "customerProfiles", [{ ...profile, phoneEnc: "not a phone" }]],
    [
      "users.email",
      "users",
      [{ id: ID, email: "a@people.invalid", erasedAt: "2026-12-01 10:00:00+00" }],
    ],
    ["users.email", "users", [{ id: ID, email: "no address", erasedAt: null }]],
    [
      "pointRequests.items",
      "pointRequests",
      [{ id: ID, items: JSON.stringify(["x".repeat(41)]), amountPence: null }],
    ],
  ])("refuses %s, naming the row and never the value", (where, table, rows) => {
    const message = said(table, ...rows);
    expect(message).toContain(where);
    expect(message).toMatch(new RegExp(`${ID}|${SHOP}`));
    expect(message).not.toMatch(/evil|myspace|Another shop|not a phone|no address|someone|xxxx/);
  });
});
