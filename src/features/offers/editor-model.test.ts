import { describe, expect, it } from "vitest";
import { bannerTemplate } from "@/lib/offers/banner-templates";
import {
  checkSpec,
  counter,
  defaultSpec,
  dropEndTime,
  type EditorSource,
  firstErrors,
  formProblems,
  fromLondonFields,
  fromShopFields,
  headlineFromTitle,
  initialDraft,
  londonFields,
  parseOfferTab,
  shopFields,
  svgDataUri,
  tabOf,
  toOfferFields,
  withTemplate,
} from "./editor-model";
import { endLabel, offerWhen } from "./when";

const NOW = new Date("2026-12-04T10:15:00Z");

const source: EditorSource = {
  kind: "shop",
  title: "Free cookie with any coffee",
  description: "Any hot drink.",
  terms: null,
  startsAt: "2026-12-05T09:00:00.000Z",
  endsAt: "2026-12-12T09:00:00.000Z",
  audience: "segment",
  audienceSegment: "close",
  ageRestricted: true,
  claimsPerCustomer: 2,
  stockLimit: 40,
  notify: false,
  banner: null,
};

describe("[P3-04] offer editor model", () => {
  it("[P3-04] tabs: unknown values fall back to Live; each phase has its tab (removed sits with ended)", () => {
    expect(parseOfferTab("drafts")).toBe("drafts");
    expect(parseOfferTab(["drafts"])).toBe("live");
    expect(parseOfferTab("removed")).toBe("live");
    expect(tabOf("running")).toBe("live");
    expect(tabOf("scheduled")).toBe("scheduled");
    expect(tabOf("draft")).toBe("drafts");
    expect(tabOf("ended")).toBe("ended");
    expect(tabOf("removed")).toBe("ended");
  });

  it("[P3-04] an unchanged start or end keeps its exact instant (a running offer's start can't change)", () => {
    const live = {
      ...source,
      startsAt: "2026-12-04T10:00:30.123Z",
      endsAt: "2026-10-25T01:30:00.000Z", // the repeated autumn hour, second time round
    };
    const draft = initialDraft(live, NOW);
    const same = toOfferFields(draft, null);
    expect(same.ok && [same.fields.startsAt, same.fields.endsAt]).toEqual([
      live.startsAt,
      live.endsAt,
    ]);
    const moved = toOfferFields({ ...draft, startTime: "11:00" }, null);
    expect(moved.ok && moved.fields.startsAt).toBe("2026-12-04T11:00:00.000Z");
  });

  it("[P3-04] UK date + time fields round-trip in winter and summer, and the spring gap moves to 02:00 BST", () => {
    expect(londonFields(new Date("2026-12-04T17:30:00Z"))).toEqual({
      date: "2026-12-04",
      time: "17:30",
    });
    expect(londonFields(new Date("2026-07-01T16:30:00Z"))).toEqual({
      date: "2026-07-01",
      time: "17:30",
    });
    expect(fromLondonFields("2026-07-01", "17:30")?.toISOString()).toBe("2026-07-01T16:30:00.000Z");
    expect(fromLondonFields("2026-12-04", "00:00")?.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    // 29 Mar 2026 01:30 doesn't exist in London: the first instant after the gap.
    expect(fromLondonFields("2026-03-29", "01:30")?.toISOString()).toBe("2026-03-29T01:00:00.000Z");
    // 25 Oct 2026 01:30 happens twice: the first (BST) one.
    expect(fromLondonFields("2026-10-25", "01:30")?.toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("[P3-04] malformed or impossible dates and times are refused, not rolled over", () => {
    expect(fromLondonFields("2026-02-31", "10:00")).toBeNull();
    expect(fromLondonFields("2026-12-04", "24:00")).toBeNull();
    expect(fromLondonFields("", "10:00")).toBeNull();
    expect(fromLondonFields("2026-12-04", "")).toBeNull();
  });

  it("[P3-04] a new form starts now and ends in 7 days at 23:59; an existing offer opens with its own values", () => {
    const fresh = initialDraft(null, NOW);
    expect(fresh).toMatchObject({
      kind: "shop",
      startNow: true,
      endDate: "2026-12-11",
      endTime: "23:59",
      audience: "all",
      claimsPerCustomer: "1",
      stockOn: false,
      bannerMode: "template",
      headlineTouched: false,
    });
    expect(initialDraft(null, NOW, { kind: "daily_drop" }).kind).toBe("daily_drop");
    const d = initialDraft(source, NOW);
    expect(d).toMatchObject({
      startNow: false,
      startDate: "2026-12-05",
      startTime: "09:00",
      endDate: "2026-12-12",
      audience: "segment",
      segment: "close",
      ageRestricted: true,
      claimsPerCustomer: "2",
      stockOn: true,
      stock: "40",
    });
    expect(d.spec.headline).toBe("Free cookie with any coffee");
  });

  it("[P3-04] a rendered banner reopens in the builder; an own upload opens in upload mode", () => {
    const spec = { ...defaultSpec("Hello"), subtext: "World" };
    const rendered = initialDraft(
      { ...source, banner: { uploadId: "u1", url: "https://cdn/x.webp", spec } },
      NOW,
    );
    expect(rendered.bannerMode).toBe("template");
    expect(rendered.spec).toEqual(spec);
    expect(rendered.headlineTouched).toBe(true);
    const own = initialDraft(
      { ...source, banner: { uploadId: "u2", url: "https://cdn/y.webp", spec: null } },
      NOW,
    );
    expect(own.bannerMode).toBe("upload");
    expect(own.upload).toEqual({ uploadId: "u2", url: "https://cdn/y.webp" });
  });

  it("[P3-04] the fields become the action's input: instants, numbers, and a segment only for a segment audience", () => {
    const d = initialDraft(source, NOW);
    const out = toOfferFields(d, "b1");
    expect(out).toEqual({
      ok: true,
      fields: {
        title: source.title,
        description: source.description,
        terms: "",
        bannerUploadId: "b1",
        startsAt: "2026-12-05T09:00:00.000Z",
        endsAt: "2026-12-12T09:00:00.000Z",
        audience: "segment",
        audienceSegment: "close",
        ageRestricted: true,
        claimsPerCustomer: 2,
        stockLimit: 40,
        notify: false,
      },
    });
    const all = toOfferFields({ ...d, audience: "all", stockOn: false, startNow: true }, null);
    expect(all.ok && all.fields).toMatchObject({
      startsAt: "now",
      audienceSegment: null,
      stockLimit: null,
    });
  });

  it("[P3-08] a new offer tells members by default, a copy too; a draft or an edit keeps its own choice", () => {
    expect(source.notify).toBe(false);
    expect(initialDraft(null, NOW).notify).toBe(true);
    expect(initialDraft(null, NOW, { kind: "daily_drop" }).notify).toBe(true);
    expect(initialDraft(source, NOW, { isNew: true }).notify).toBe(true);
    expect(initialDraft(source, NOW).notify).toBe(false);
    expect(initialDraft({ ...source, notify: true }, NOW).notify).toBe(true);
  });

  it("[P3-04] a Daily Drop sends no dates (it runs from publish to UK midnight)", () => {
    const out = toOfferFields({ ...initialDraft(source, NOW), kind: "daily_drop" }, "b1");
    expect(out.ok && out.fields).toMatchObject({ startsAt: "now", endsAt: null });
  });

  it("[P3-04] bad numbers and dates come back as field errors before anything is sent", () => {
    const d = { ...initialDraft(null, NOW), title: "Pie", description: "Any pie." };
    const out = toOfferFields(
      {
        ...d,
        claimsPerCustomer: "11",
        stockOn: true,
        stock: "0",
        endDate: "",
        startNow: false,
        startTime: "",
      },
      null,
    );
    expect(out).toEqual({
      ok: false,
      errors: {
        startsAt: "Choose a start date and time.",
        endsAt: "Choose an end date and time.",
        claimsPerCustomer: "Between 1 and 10.",
        stockLimit: "Between 1 and 10,000.",
      },
    });
    expect(toOfferFields({ ...d, claimsPerCustomer: "" }, null).ok).toBe(false);
    expect(toOfferFields({ ...d, stockOn: true, stock: "10001" }, null).ok).toBe(false);
  });

  it("[P3-04] every problem shows before a banner is made: texts, the banner's words, a missing picture", () => {
    const d = { ...initialDraft(source, NOW), bannerMode: "template" as const };
    const good = { ...d, spec: defaultSpec("Free pie") };
    expect(formProblems(good, true)).toBeNull();
    const long = { ...good, title: "é".repeat(61), description: " ", terms: "x".repeat(501) };
    expect(formProblems(long, true)).toEqual({
      title: "Use 60 characters or fewer.",
      description: "Add a description.",
      terms: "Use 500 characters or fewer.",
    });
    expect(formProblems({ ...good, title: "é".repeat(60) }, true)).toBeNull();
    const wordless = { ...good, spec: defaultSpec("") };
    expect(Object.keys(formProblems(wordless, true) ?? {})).toEqual(["headline"]);
    expect(formProblems(wordless, false)).toBeNull(); // a draft may wait for its banner
    const bare = { ...good, bannerMode: "upload" as const, upload: null };
    expect(formProblems(bare, true)).toEqual({ banner: "Add a banner before you publish." });
  });

  it("[P3-04] the headline follows the title up to 60 characters", () => {
    expect(headlineFromTitle("  20% off  ")).toBe("20% off");
    expect(headlineFromTitle("W".repeat(70))).toBe("W".repeat(60));
  });

  it("[P3-04] a new template keeps the colour only when it has it, and brings its own alignment", () => {
    const dark = defaultSpec("Hi");
    const light = withTemplate(dark, "crown");
    const crown = bannerTemplate("crown");
    expect(crown.colours.map((c) => c.id)).toContain(light.colour);
    expect(light.align).toBe("center");
    expect(withTemplate(light, "ribbon").colour).toBe(light.colour);
  });

  it("[P3-04] the spec check is the server's: a stable key for a valid banner, the fonts' charset refused", () => {
    const a = checkSpec({ ...defaultSpec("Coffee  time"), subtext: "" });
    const b = checkSpec({ ...defaultSpec("Coffee time"), subtext: " " });
    expect(a.ok && b.ok && a.key === b.key).toBe(true);
    const bad = checkSpec(defaultSpec("Coffee ☕"));
    expect(bad).toEqual({
      ok: false,
      errors: { headline: "The banner can't show ☕: use letters, numbers and punctuation." },
    });
    expect(checkSpec(defaultSpec("")).ok).toBe(false);
  });

  it("[P3-04] counters count code points; refusals map to their first message per field", () => {
    expect(counter(" 🎉ab ", 60)).toBe("3 / 60");
    expect(firstErrors({ title: ["A", "B"], terms: [] })).toEqual({ title: "A" });
    expect(firstErrors(undefined)).toEqual({});
  });

  it("[P3-04] an SVG goes into the page only as an encoded data URI", () => {
    const uri = svgDataUri('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
    expect(uri.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(uri).not.toMatch(/[<>"]/);
  });
});

describe("[P3-04] offer dates in words", () => {
  const base = { kind: "shop" as const, endedAt: null };
  it("[P3-04] live, scheduled, ended and ended early read in UK time, the exclusive end shown as its last minute", () => {
    const run = { startsAt: "2026-12-04T09:00:00Z", endsAt: "2026-12-12T00:00:00Z" };
    expect(offerWhen({ ...base, ...run, phase: "running" })).toBe("Until 11 Dec 2026, 23:59");
    expect(offerWhen({ ...base, ...run, phase: "scheduled" })).toBe(
      "Starts 4 Dec 2026, 09:00, ends 11 Dec 2026, 23:59",
    );
    expect(offerWhen({ ...base, ...run, phase: "ended" })).toBe("Ended 11 Dec 2026, 23:59");
    expect(offerWhen({ ...base, ...run, phase: "ended", endedAt: "2026-12-05T14:00:00Z" })).toBe(
      "Ended early 5 Dec 2026, 14:00",
    );
  });

  it("[P3-04] an end at UK midnight reads as 23:59 the day before (summer too); any other end as chosen", () => {
    expect(endLabel(new Date("2026-12-12T00:00:00Z"))).toBe("11 Dec 2026, 23:59");
    expect(endLabel(new Date("2026-07-01T23:00:00Z"))).toBe("1 Jul 2026, 23:59");
    expect(endLabel(new Date("2026-12-10T23:59:00Z"))).toBe("10 Dec 2026, 23:59");
  });

  it("[P3-04] drafts: a Drop runs on its publish day; a shop draft shows what it has", () => {
    const draft = { ...base, phase: "draft" as const, startsAt: null };
    expect(offerWhen({ ...draft, kind: "daily_drop", endsAt: null })).toBe(
      "Runs until 23:59 on the day you publish it",
    );
    expect(offerWhen({ ...draft, endsAt: null })).toBe("Dates not set");
    expect(offerWhen({ ...draft, endsAt: "2026-07-02T09:00:00Z" })).toBe("Until 2 Jul 2026, 10:00");
  });
});

describe("[DI-03] offers on the shop's own clock", () => {
  it("the fields hold and read the shop's date and time (India's half hour, Riyadh's next day)", () => {
    expect(shopFields(new Date("2026-12-29T20:30:00Z"), "IN")).toEqual({
      date: "2026-12-30",
      time: "02:00",
    });
    expect(fromShopFields("2026-12-30", "02:00", "IN")?.toISOString()).toBe(
      "2026-12-29T20:30:00.000Z",
    );
    expect(fromShopFields("2026-12-30", "23:59", "SA")?.toISOString()).toBe(
      "2026-12-30T20:59:00.000Z",
    );
    expect(fromShopFields("2026-02-31", "10:00", "PK")).toBeNull();
    // A UK clock-change day has no missing hour there.
    expect(fromShopFields("2026-03-29", "01:30", "SA")?.toISOString()).toBe(
      "2026-03-28T22:30:00.000Z",
    );
  });

  it("a new offer starts from the shop's today and ends at its 23:59", () => {
    const now = new Date("2026-12-22T21:30:00Z"); // 00:30 on the 23rd in Riyadh
    const d = initialDraft(null, now, { country: "SA" });
    expect(d).toMatchObject({ startDate: "2026-12-23", startTime: "00:30", endDate: "2026-12-30" });
    const out = toOfferFields({ ...d, title: "Tea", description: "Any tea." }, null, "SA");
    expect(out.ok && out.fields.endsAt).toBe("2026-12-30T20:59:00.000Z");
  });

  it("an unchanged saved time keeps its exact instant; a changed one is the shop's", () => {
    const d = initialDraft({ ...source, startsAt: "2026-12-05T09:00:30.123Z" }, NOW, {
      country: "IN",
    });
    expect(d).toMatchObject({ startDate: "2026-12-05", startTime: "14:30" });
    const same = toOfferFields(d, null, "IN");
    expect(same.ok && same.fields.startsAt).toBe("2026-12-05T09:00:30.123Z");
    const moved = toOfferFields({ ...d, startTime: "15:00" }, null, "IN");
    expect(moved.ok && moved.fields.startsAt).toBe("2026-12-05T09:30:00.000Z");
  });

  it("offerWhen and endLabel read on the shop's clock; its own midnight reads as 23:59", () => {
    const o = {
      kind: "shop" as const,
      phase: "scheduled" as const,
      startsAt: "2026-12-23T06:00:00Z",
      endsAt: "2026-12-30T21:00:00Z",
      endedAt: null,
    };
    expect(offerWhen(o, "SA")).toBe("Starts 23 Dec 2026, 09:00, ends 30 Dec 2026, 23:59");
    expect(offerWhen(o)).toBe("Starts 23 Dec 2026, 06:00, ends 30 Dec 2026, 21:00");
    expect(endLabel(new Date("2026-12-23T00:00:00Z"), "SA")).toBe("23 Dec 2026, 03:00");
  });

  it("a Daily Drop still ends at UK midnight, said on the shop's clock", () => {
    const winter = new Date("2026-12-22T12:00:00Z");
    expect(dropEndTime(winter, "GB")).toBeNull();
    expect(dropEndTime(winter)).toBeNull();
    expect(dropEndTime(winter, "SA")).toBe("03:00");
    expect(dropEndTime(winter, "IN")).toBe("05:30");
    expect(dropEndTime(new Date("2026-07-01T12:00:00Z"), "PK")).toBe("04:00"); // BST
    const draft = {
      kind: "daily_drop" as const,
      phase: "draft" as const,
      startsAt: null,
      endsAt: null,
      endedAt: null,
    };
    expect(offerWhen(draft, "SA", "03:00")).toBe("Runs until the next 03:00 after you publish it");
  });
});
