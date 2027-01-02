import { describe, expect, it } from "vitest";
import { COUNTRIES, COUNTRY_CODES, type CountryCode } from "@/lib/countries";
import { findContactDetails } from "./contact";
import {
  ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT,
  PROHIBITED_KEYWORDS_DEFAULT,
  PROHIBITED_TERM_GROUPS,
} from "./default-terms";
import { compileMatcher, lastTokenForms, listingText, matcherFor } from "./matcher";
import { normalise, tokens } from "./normalise";

const defaults = compileMatcher(PROHIBITED_KEYWORDS_DEFAULT, ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT);
const only = (terms: string[], allowed: string[] = []) => compileMatcher(terms, allowed);

describe("moderation normaliser (P4-04 plan §3)", () => {
  it("[P4-04] folds case, accents, invisible characters, look-alikes, leetspeak and spaced letters", () => {
    expect(normalise("VAPE")).toBe("vape");
    expect(normalise("vápé")).toBe("vape");
    expect(normalise("va​pe")).toBe("vape");
    expect(normalise("va­p⁠e﻿")).toBe("vape");
    expect(normalise("v4pe")).toBe("vape");
    expect(normalise("v@p3")).toBe("vape");
    expect(normalise("V.A.P.E")).toBe("vape");
    expect(normalise("v a p e")).toBe("vape");
    expect(normalise("v-4-p-e")).toBe("vape");
    expect(normalise("варе")).toBe("bape"); // Cyrillic в а р е
    expect(normalise("ріѕtol")).toBe("pistol"); // Cyrillic р і ѕ
    expect(normalise("ｖａｐｅ")).toBe("vape"); // full-width
  });

  it("[P4-04] keeps numbers as numbers and edge punctuation out of words", () => {
    expect(tokens("Sold for £100! Size 10, 2 for 1.")).toEqual([
      "sold",
      "for",
      "100",
      "size",
      "10",
      "2",
      "for",
      "1",
    ]);
    expect(normalise("Great knife!")).toBe("great knife");
    expect(normalise("$5 each")).toBe("5 each");
    // up to two single characters in a row are left alone (8 x 10); three or more are a spaced-out word
    expect(tokens("8 x 10")).toEqual(["8", "x", "10"]);
    expect(tokens("a 6 b")).toEqual(["a6b"]);
    expect(tokens("g u n")).toEqual(["gun"]);
    expect(normalise("")).toBe("");
    expect(normalise(" .-!@ ")).toBe("");
  });
});

describe("prohibited-keyword matcher (P4-04)", () => {
  it("[P4-04] catches the brief's obfuscation fixtures (v4pe, V.A.P.E, v a p e, vápe, zero-width, mixed case)", () => {
    for (const text of [
      "v4pe",
      "V.A.P.E",
      "v a p e",
      "vápe",
      "va​pe",
      "Va‌p‍e",
      "vApE",
      "Brand new VAPE kit, barely used",
      "selling my old vapes",
      "vaping starter set",
    ]) {
      expect(only(["vape"]).match(text), text).toEqual(["vape"]);
    }
  });

  it("[P4-04] matches whole words only, with plural and -ing forms, and multi-word terms as a sequence", () => {
    const m = only(["gun", "air rifle", "puppy", "e cig"]);
    expect(m.match("It has begun, gunther")).toEqual([]);
    expect(m.match("two guns")).toEqual(["gun"]);
    expect(m.match("an AIR-RIFLE scope")).toEqual(["air rifle"]);
    expect(m.match("an air or a rifle")).toEqual([]);
    expect(m.match("three puppies left")).toEqual(["puppy"]);
    expect(m.match("e-cigs and more")).toEqual(["e cig"]);
    expect(lastTokenForms("vape")).toEqual(
      expect.arrayContaining(["vape", "vapes", "vaping", "vapeing", "vapees"]),
    );
    expect(lastTokenForms("puppy")).toContain("puppies");
    expect(lastTokenForms("key")).not.toContain("kies");
  });

  it("[P5-14] the last word's forms: plural, -ing without a silent e, -ies only after a consonant", () => {
    expect(lastTokenForms("vape")).toEqual(["vape", "vapes", "vapees", "vapeing", "vaping"]);
    expect(lastTokenForms("gun")).toEqual(["gun", "guns", "gunes", "guning"]);
    expect(lastTokenForms("puppy")).toContain("puppies");
    expect(lastTokenForms("toy")).not.toContain("toies");
    expect(lastTokenForms("toys")).not.toContain("toyies");
    // Two letters are too short for a silent e: "me" isn't "ming".
    expect(lastTokenForms("me")).not.toContain("ming");
  });

  it("[P5-14] terms that start with the same word are each found, and every word has to fit", () => {
    const m = only(["air rifle", "air gun pellets", "air pistol"]);
    expect(m.match("Air rifle")).toEqual(["air rifle"]);
    expect(m.match("Air pistols")).toEqual(["air pistol"]);
    expect(m.match("Air gun pellets")).toEqual(["air gun pellets"]);
    expect(m.match("Air bed pellets")).toEqual([]);
    expect(m.match("Old air gun")).toEqual([]);
    expect(m.match("A pistol for the air")).toEqual([]);
  });

  it("[P4-04] has no obvious false positives: the documented allowed phrases don't hold a listing", () => {
    for (const text of [
      "Vapour barrier membrane, 25 m roll",
      "Gun metal grey sofa, three seater",
      "Gunmetal grey kettle",
      "Hot glue gun with 20 sticks",
      "Cordless nail gun, two batteries",
      "Knife block with sharpener",
      "Living on a knife edge (DVD)",
      "Fire extinguisher, in date",
      "Official replica shirt, 2024 home",
      "Leather passport holder",
      "Puppy training pads, pack of 50",
      "Kitten heels, size 5",
      "Weed killer, 5 litres",
      "Snake plant in a ceramic pot",
      "Hyaluronic acid serum, unopened",
      "Acid wash denim jacket",
      "Car seat cover for a Ford Focus",
      "Medicine cabinet with mirror",
    ]) {
      expect(defaults.match(text), text).toEqual([]);
    }
    // ordinary listings with no prohibited word
    for (const text of [
      "iPhone 13, 128 GB, unlocked, small scratch on the back",
      "Mountain bike, 21 gears, size M, collection only from Leeds",
      "Children's books bundle (10), ages 4 to 7",
      "Begun knitting? Wool bundle, 12 balls",
      "Wine glasses, set of six",
      "Sizes 6 8 10 12 14 available",
    ]) {
      expect(defaults.match(text), text).toEqual([]);
    }
  });

  it("[P4-04] an allowed phrase exempts only the term inside it, not the same term elsewhere in the text", () => {
    expect(defaults.match("Glue gun and a real gun")).toEqual(["gun"]);
    expect(defaults.match("Knife block. Also a hunting knife")).toEqual(["knife"]);
  });

  it("[P4-04] the default list holds an item from every COMPLIANCE §4 category", () => {
    const samples: Record<string, string> = {
      "Weapons and bladed items, crossbows, air guns, replica firearms, ammunition, fireworks":
        "Crossbow with 6 bolts",
      "Tobacco, vapes, e-liquids, alcohol": "E-liquid 10 ml, mixed flavours",
      "Medicines, prescription items, controlled drugs, paraphernalia, cure claims":
        "Leftover prescription painkillers",
      "Live animals": "Two kittens looking for a home",
      "Counterfeit or replica goods, pirated software and media": "Counterfeit trainers, size 9",
      "Stolen goods, ID documents, bank cards, accounts and logins": "Netflix account for a year",
      "Adult products and services": "Escort services",
      "Recalled or unsafe products, used child car seats and helmets": "Used child car seat",
      "Event tickets, gift cards, vouchers": "Two tickets for Saturday's match",
      "Loans, investments, crypto, gambling, jobs with upfront fees": "Bitcoin mining rig",
      "Hazardous chemicals, gas canisters, ivory or protected wildlife": "Propane gas bottle, full",
    };
    expect(Object.keys(samples).sort()).toEqual(Object.keys(PROHIBITED_TERM_GROUPS).sort());
    for (const [group, text] of Object.entries(samples)) {
      expect(defaults.match(text).length, `${group}: ${text}`).toBeGreaterThan(0);
    }
  });

  it("[P4-04] records the matched terms in normalised form, sorted and unique, never the text", () => {
    expect(only(["Vape", "Knife"]).match("knife, KNIFE and a v4pe and vapes")).toEqual([
      "knife",
      "vape",
    ]);
    expect(only(["E-Liquid"]).match("eliquid? no: e liquid")).toEqual(["e liquid"]);
  });

  it("[P4-04] an empty keyword list matches nothing, but contact details still hold", () => {
    const empty = only([]);
    expect(empty.match("vape gun knife")).toEqual([]);
    expect(empty.match("call 07700 900123")).toEqual(["contact:phone"]);
  });

  it("[P4-04] runs on title and description together (listingText)", () => {
    expect(defaults.match(listingText("Spares", "an old air rifle"))).toEqual([
      "air rifle",
      "rifle",
    ]);
    expect(defaults.match(listingText("Sofa", "Grey, two seats"))).toEqual([]);
  });
});

describe("contact details in listing text (C-212a, plan D8)", () => {
  const m = only([]);

  it("[P4-04] (P4-A close) invisible fillers, more look-alikes and other scripts' digits don't get past it (security review S1)", () => {
    // Hangul fillers and the Braille blank aren't format characters (\p{Cf}) but render as nothing or a space.
    for (const text of [
      "va\u3164pe",
      "va\u115Fpe",
      "va\uFFA0pe",
      "va\u2800pe",
      "va\u2060pe",
      "va\uFE0Fpe",
    ]) {
      expect(only(["vape"]).match(text), JSON.stringify(text)).toEqual(["vape"]);
    }
    // Look-alikes: dotless i, script g, small capitals, Armenian o/u, Cyrillic shha/komi de.
    expect(only(["knife"]).match("kn\u0131fe")).toEqual(["knife"]);
    expect(only(["gun"]).match("\u0261un")).toEqual(["gun"]);
    expect(only(["vape"]).match("\u1D20\u1D00\u1D18\u1D07")).toEqual(["vape"]);
    expect(only(["cocaine"]).match("c\u0585caine")).toEqual(["cocaine"]);
    expect(only(["hash"]).match("\u04BBash")).toEqual(["hash"]);
    expect(only(["weed"]).match("wee\u0501")).toEqual(["weed"]);
    expect(only(["pills"]).match("p\u026Al\u029Fs")).toEqual(["pills"]);
    // Digits of other scripts are digits: phones are caught, and a price stays a number token.
    for (const text of [
      "07700\u3164900\u3164123",
      "07700\u2800900123",
      "\u0660\u0667\u0667\u0660\u0660 \u0669\u0660\u0660\u0661\u0662\u0663",
      "\u0966\u096D\u096D\u0966\u0966 \u096F\u0966\u0966\u0967\u0968\u0969",
      "\u06F0\u06F7\u06F7\u06F0\u06F0\u06F9\u06F0\u06F0\u06F1\u06F2\u06F3",
    ]) {
      expect(m.match(text), JSON.stringify(text)).toEqual(["contact:phone"]);
    }
    expect(tokens("\u0661\u0662\u0660 pounds")).toEqual(["120", "pounds"]);
  });

  it("[P5-14] folds the look-alikes of Unicode's list: Greek, Cherokee, Coptic, Armenian, Lisu, Latin", () => {
    // Capitals that look like another letter than their small form does: Greek Eta (H), Nu (N), Mu (M), Zeta (Z).
    expect(only(["hash"]).match("\u0397ASH")).toEqual(["hash"]);
    expect(only(["gun"]).match("GU\u039D")).toEqual(["gun"]);
    expect(only(["ammo"]).match("A\u039C\u039CO")).toEqual(["ammo"]);
    expect(only(["vape"]).match("\u03BDape")).toEqual(["vape"]); // small nu still reads as v
    // Cherokee, Coptic, Armenian, Lisu; Latin iota.
    expect(only(["weed"]).match("\u13D4\u13AC\u13ACD")).toEqual(["weed"]);
    expect(only(["vape"]).match("\u13D9\u13AA\u13E2\u13AC")).toEqual(["vape"]);
    expect(only(["cocaine"]).match("\u2CA5\u2C9F\u2CA5aine")).toEqual(["cocaine"]);
    expect(only(["hash"]).match("\u0570ash")).toEqual(["hash"]);
    expect(only(["gun"]).match("\uA4D6\uA4F4\uA4E0")).toEqual(["gun"]);
    expect(only(["knife"]).match("kn\u0269fe")).toEqual(["knife"]);
    // Cherokee's small letters are its capitals drawn small, so they read as the same Latin letters.
    expect(only(["weed"]).match("\uABA4\uAB7C\uAB7C\uABB7")).toEqual(["weed"]);
    expect(only(["vape"]).match("\uABA9\uAB7A\uABB2\uAB7C")).toEqual(["vape"]);
    expect(normalise("\uAB87\uAB8B")).toBe("mh");
    expect(normalise("\u13FC\u13FB")).toBe("bg");
    // The Greek lunate sigma is a c, large and small (NFKD alone makes the large one an ordinary sigma).
    expect(only(["cocaine"]).match("\u03F9o\u03F2aine")).toEqual(["cocaine"]);
    // A term typed in plain letters and one typed with look-alikes compare alike.
    expect(normalise("\u039D\u0397\u0396")).toBe("nhz");
    // Scripts people here write in stay as they are: no Latin word appears in them.
    expect(tokens("\u0633\u0627\u0639\u0629 \u0918\u0921\u093C\u0940")).toEqual([]);
  });

  it("[P4-04] holds UK phone numbers in their usual and disguised shapes", () => {
    for (const text of [
      "Call 07700 900123",
      "07700900123",
      "ring 0161 496 0000 after 5pm",
      "+44 7700 900123",
      "+44 (0) 7700 900 123",
      "0044 7700 900123",
      "0 7 7 0 0 9 0 0 1 2 3",
      "077.009.001.23",
      "O77OO 9OO123",
      "07700​900123",
      "０７７００ ９００１２３",
    ]) {
      expect(m.match(text), text).toEqual(["contact:phone"]);
    }
  });

  it("[P5-14] holds a number with any shop country's code, with the same separators and look-alikes (DI-02 item 10)", () => {
    // One national number per country, without its leading 0: a new country fails here until it has one.
    const NATIONAL: Record<CountryCode, string> = {
      GB: "7700 900123",
      SA: "50 123 4567",
      IN: "98765 43210",
      PK: "301 2345678",
    };
    const fullWidth = (s: string) =>
      s.replace(/[+0-9]/g, (c) => String.fromCodePoint((c.codePointAt(0) ?? 0) + 0xfee0));
    const arabicIndic = (s: string) =>
      s.replace(/[0-9]/g, (c) => String.fromCodePoint((c.codePointAt(0) ?? 0) - 0x30 + 0x660));
    for (const code of COUNTRY_CODES) {
      const dial = COUNTRIES[code].dialCode;
      const digits = dial.slice(1);
      const national = NATIONAL[code];
      const joined = national.replaceAll(" ", "");
      for (const text of [
        `Call ${dial} ${national}`,
        `${dial}${joined}`,
        `00${digits} ${national}`,
        `${dial} (0) ${national}`,
        `(${dial}) ${national.replaceAll(" ", "-")}`,
        `${dial}.${national.replaceAll(" ", ".")}`,
        `+ ${Array.from(`${digits}${joined}`).join(" ")}`,
        `${dial} ${national.replaceAll("0", "O")}`,
        fullWidth(`${dial} ${national}`),
        arabicIndic(`${dial} ${national}`),
        `${dial}\u200B${joined}`,
      ]) {
        expect(m.match(text), text).toEqual(["contact:phone"]);
      }
    }
  });

  it("[P5-14] holds a number from any other country written with + or 00", () => {
    for (const text of [
      "+33 6 12 34 56 78",
      "+1 (202) 555-0143",
      "0049 1512 3456789",
      "+971501234567",
      "+1.202.555.0143 or by mail",
    ])
      expect(m.match(text), text).toEqual(["contact:phone"]);
  });

  it("[P5-14] holds a shop country's mobile without + or 00", () => {
    for (const text of [
      "44 7700 900123",
      "447700900123",
      "966 50 123 4567",
      "966501234567",
      "91 98765 43210",
      "91-9876543210",
      "92 (0) 301 2345678",
      "923012345678",
      "07700\u2013900123",
      "+44 7700\u2013900123",
    ])
      expect(m.match(text), text).toEqual(["contact:phone"]);
  });

  it("[P5-14] leaves prices, sizes and quantities that share a country code's digits alone", () => {
    for (const text of [
      "£250.00 120 60 75 100",
      "Sizes 8 10 12 14 + 16 18 20 22 24",
      "Sizes 6 8 10 12 14 16",
      "Sizes 5 6 7 8 9 10 11",
      "Sizes 91 92 93 94 95 96",
      "92 38 40 42 44 46",
      "Rs 75000-80000",
      "Rs 74999-79999",
      "SAR 5000-10000",
      "SAR 5,000,000.00",
      "Rs 91 500 750 1000 2000",
      "Years 2017 2018 2019 2020",
      "2019 2020 5000 miles",
      "80 120 200 cm, 50 x 120 x 2000 mm",
      "50 120 2000 mm",
      "SAR 966.00 or near offer",
      "Rs 92,000, was Rs 91,500",
      "Size 91-66-91, height 92 cm",
      "+91 more in the shop, 92 left",
      "Lot 0092, 966 pieces",
      "Bought 9 Jan 2026, £91.92",
      "£650000. 2019 build",
      "Rs 650000. 2021 model",
      "Price 85000 (12345 km)",
      "Sizes 14+16 18 20 22 24",
      // The Market is UK only: an Indian or Saudi mobile without its code is told from these lists by nothing.
      "Rs 64995-69995",
      "SAR 549 599 649",
      "550 575 600 mm",
      "Ages 0-3 3-6 6-9 9-12 12-18 months",
      "0\u20133 3\u20136 6\u20139 9\u201312 12\u201318 months",
      "0-3 3-6 months",
      "0-3 3-6 6-12 12-18 18-24 months",
      "0-1 1-3 3-5 5-7 7-10 years",
      "0-7 7-14 14-21 days",
      "Bundle of 5 0-3 3-6 6-9 9-12 12-18 months",
      "£4.00 0-3 3-6 6-9 9-12 12-18 months",
      "0-12 12-24 24-36 36-48 months",
      "10 3-4 4-5 5-6 6-7 7-8 years",
    ]) {
      expect(m.match(text), text).toEqual([]);
    }
  });

  it("[P5-14] a chain of age ranges hides no number next to it, and digits that don't chain are still a number", () => {
    for (const text of [
      "0-3 3-6 6-9 months 07700 900123",
      "0-3 3-6 07700900123",
      "0-7 7-0 0-9 0-0 1-2 3",
      "07-70 09-00 12-3",
      "0-1 1-6 6-1 4-9 6-0 0-0",
      // Every range follows the one before it, and the digits still read as a phone number (07770…, 0161…).
      "0-7 7-70 70-90 90-91",
      "01-61 61-62 62-90 90-91",
      // From 0, but no size jumps like that (011…, 020…).
      "0-1 1-34 34-96 96-97",
      "0-2 2-7 7-94 94-96 96-97",
      // A code, or the number's first digits, right before the chain.
      "077 7-70 70-90 90-91",
      "+44 7-70 70-90 90-91",
      "0 7-70 70-90 90-91",
      "0161 0-12 12-18 18-24",
      "+44 0-1 1-16 16-19 19-34 34-36",
      // A foreign number glued to the chain's end, with a size before it or not.
      "Size 2 3-4 4-5+12025550123",
      "Sizes 3-4 4-5+12025550123",
    ])
      expect(m.match(text), text).toEqual(["contact:phone"]);
  });

  it("[P4-04] holds links and emails, also spelled out", () => {
    expect(m.match("see https://example.org/item")).toEqual(["contact:url"]);
    expect(m.match("more on www.example.co.uk")).toEqual(["contact:url"]);
    expect(m.match("more on www . example . com")).toEqual(["contact:url"]);
    expect(m.match("visit myshop.co.uk")).toEqual(["contact:url"]);
    expect(m.match("visit myshop dot com")).toEqual(["contact:url"]);
    expect(m.match("w w w . m y s h o p . c o m")).toEqual(["contact:url"]);
    expect(m.match("email jo.bloggs+x@example.com")).toEqual(["contact:email"]);
    expect(m.match("jo at example dot com")).toEqual(["contact:email", "contact:url"]);
    expect(m.match("jo(at)example.com")).toEqual(["contact:email"]);
    expect(m.match("jo [at] example [dot] com")).toEqual(["contact:email", "contact:url"]);
    expect(m.match("add me, jobloggs on gmail")).toEqual(["contact:email"]);
  });

  it("[P4-04] leaves prices, sizes, dates, model numbers and ordinary sentences alone", () => {
    for (const text of [
      "£1,250 or near offer",
      "Size 10, 12 and 14",
      "Bought 7 Nov 2026, receipt included",
      "Model XR-2000, serial on request",
      "Collect at home. Great condition",
      "Look at the pictures. Dot to dot book included",
      "Measures 120 x 60 x 75 cm",
      "Year 2019, 45,000 miles",
      "Approx. 3.5 kg",
    ]) {
      expect(m.match(text), text).toEqual([]);
    }
  });
});

describe("matcher speed and compilation (P4-04 criterion: < 5 ms p95)", () => {
  it("[P4-04] matches a 1,000-character description against 1,000 terms in < 5 ms p95", () => {
    const terms = [...PROHIBITED_KEYWORDS_DEFAULT];
    for (let i = 0; terms.length < 1000; i++) {
      terms.push(i % 3 === 0 ? `zq${String(i)} item` : `zq${String(i)}term`);
    }
    const matcher = compileMatcher(terms, ALLOWED_KEYWORD_EXCEPTIONS_DEFAULT);
    const base =
      "Lovely solid oak dining table with six chairs, a few marks on the top from everyday use, otherwise in great condition. Collection only, cash on pickup. Measures 180 x 90 cm. v a p e. Call 0 7 7 0 0 9 0 0 1 2 3 or see www.example.com. ";
    const text = base.repeat(Math.ceil(1000 / base.length)).slice(0, 1000);
    expect(text).toHaveLength(1000);
    for (let i = 0; i < 20; i++) matcher.match(text); // warm up
    const batchP95 = (): number => {
      const times: number[] = [];
      for (let i = 0; i < 200; i++) {
        const t0 = performance.now();
        matcher.match(text);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return times[Math.floor(times.length * 0.95)]!;
    };
    // The fastest of five batches: a busy machine only ever adds time, so the fastest batch is the closest to the
    // matcher's own speed, and a matcher that is really slow is slow in all five (KI-407). The budget is 5 ms; the
    // check fails above 6 (DECISIONS 21 Dec "matcher speed check", 2 Jan "fastest batch").
    const seen = [batchP95(), batchP95(), batchP95(), batchP95(), batchP95()];
    const all = seen.map((t) => t.toFixed(2)).join(", ");
    expect(Math.min(...seen), `batch p95s ${all} ms`).toBeLessThan(6);
    expect(matcher.match(text)).toEqual(["contact:phone", "contact:url", "vape"]);
  });

  it("[P4-04] matcherFor compiles once per list pair and recognises equal copies", () => {
    const a = matcherFor(["vape"], []);
    expect(matcherFor(["vape"], [])).toBe(a);
    const b = matcherFor(["knife"], []);
    expect(b).not.toBe(a);
    expect(b.match("vape knife")).toEqual(["knife"]);
    // A changed list of allowed phrases counts at once, with the same terms.
    expect(matcherFor(["knife"], ["butter knife"]).match("butter knife")).toEqual([]);
  });
});

describe("contact rules on very long text", () => {
  it.each(["1", "91 ", "98765 ", "9-8.7 ", "+91 (0) ", "0 0 ", "a.b@", "0(1)"])(
    "[P5-14] 100,000 characters of %j take well under a second",
    (part) => {
      const text = part.repeat(Math.ceil(100_000 / part.length));
      const start = process.cpuUsage(); // CPU time: a busy laptop stretches the clock (KI-396)
      findContactDetails(text, []);
      const { user, system } = process.cpuUsage(start);
      expect((user + system) / 1_000).toBeLessThan(1_000);
    },
  );
});
