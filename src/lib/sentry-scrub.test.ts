import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubEvent, scrubText, scrubUrl } from "./sentry-scrub";

describe("[P0-13] C-26: Sentry events carry no PII and no sign-in tokens", () => {
  it("strips token and code query parameters (the sign-in confirm URL carries the token)", () => {
    expect(scrubUrl("https://moz.example/sign-in/confirm?token=abc123&returnTo=%2Fwallet")).toBe(
      "https://moz.example/sign-in/confirm?token=[redacted]&returnTo=%2Fwallet",
    );
    expect(scrubUrl("/api/auth/callback/google?code=4%2F0Ab&state=xyz")).toBe(
      "/api/auth/callback/google?code=[redacted]&state=[redacted]",
    );
    expect(scrubUrl("/x?email=jane%40example.com&otp=123456&resetToken=t")).toBe(
      "/x?email=[redacted]&otp=[redacted]&resetToken=[redacted]",
    );
    expect(scrubUrl("/wallet#access_token=abc")).toBe("/wallet");
    expect(scrubUrl("/plain")).toBe("/plain");
    // [P5-14] A signed upload address (its breadcrumb would hold a link that still works for a while).
    expect(
      scrubUrl(
        "https://r2.example/k.webp?X-Amz-Credential=abc&X-Amz-Expires=300&X-Amz-Signature=def",
      ),
    ).toBe(
      "https://r2.example/k.webp?X-Amz-Credential=[redacted]&X-Amz-Expires=300&X-Amz-Signature=[redacted]",
    );
    // [P5-14] A member's invite code.
    expect(scrubUrl("/s/shop?ref=INVITE42&tab=offers")).toBe("/s/shop?ref=[redacted]&tab=offers");
    expect(scrubUrl("not a url ?token=zzz")).not.toContain("zzz");
  });

  it("scrubs emails, phone numbers, bearer tokens and token URLs inside free text", () => {
    const text = scrubText(
      "Failed for jane.doe@example.com (+44 7700 900123) Bearer abc.def at /sign-in/confirm?token=sekret",
    );
    expect(text).not.toMatch(/jane|7700|abc\.def|sekret/);
    expect(text).toContain("/sign-in/confirm?token=[redacted]");
  });

  it("keeps request ids (UUIDs) whole even when a group is mostly digits, and still scrubs a phone beside one", () => {
    // CI run 42984090179: a random request id ending in 10+ digits was half-redacted (about 1 run in 100).
    const ids = [
      "a0f26d5a-8e59-4944-949f-123456789012",
      "01234567-8901-4234-8567-890123456789",
      "A0F26D5A-8E59-4944-949F-12345678901B",
    ];
    for (const id of ids) {
      expect(scrubText(`request ${id} failed`)).toBe(`request ${id} failed`);
    }
    const mixed = scrubText(`request ${ids[0] ?? ""} for 07700900123 / +44 7700 900123`);
    expect(mixed).toContain(ids[0]);
    expect(mixed).not.toMatch(/07700900123|7700 900123/);
    // Digits running on past a UUID-shaped prefix are not a UUID: still scrubbed.
    expect(scrubText("a0f26d5a-8e59-4944-949f-1234567890123456")).not.toContain("1234567890123456");
    // Drizzle's bound values, over several lines, in a message and in a stack.
    const failed = "Failed query: select $1\nparams: Jane Doe,line one\nline two";
    expect(scrubText(failed)).toBe("Failed query: select $1\nparams: [redacted]");
    expect(scrubText(`${failed}\n    at run (db.ts:1:2)`)).toBe(
      "Failed query: select $1\nparams: [redacted]\n    at run (db.ts:1:2)",
    );
    // P5-07 (L152): a value that looks like a frame start doesn't end the match early.
    expect(
      scrubText("Failed query: select $1\nparams: Jane\n    at Doe\n    at run (db.ts:1:2)"),
    ).toBe("Failed query: select $1\nparams: [redacted]\n    at run (db.ts:1:2)");
  });

  it("removes user, cookies, headers (but the request id), body and query string; keeps tags", () => {
    const event = scrubEvent({
      message: "boom for jane@example.com",
      user: { id: "u1", email: "jane@example.com", ip_address: "203.0.113.9" },
      request: {
        url: "https://moz.example/sign-in/confirm?token=abc",
        query_string: "token=abc",
        cookies: { "__Secure-moz.session": "s" },
        headers: {
          cookie: "a=b",
          authorization: "Bearer x",
          "x-request-id": "req-1",
          "user-agent": "UA",
        },
        data: { email: "jane@example.com" },
      },
      exception: { values: [{ type: "Error", value: "no user jane@example.com" }] },
      tags: { request_id: "req-1", action: "renameShop" },
      extra: { email: "jane@example.com", count: 3, nested: { note: "call 07700900123" } },
    });
    expect(event.user).toBeUndefined();
    expect(event.request).toEqual({
      url: "https://moz.example/sign-in/confirm?token=[redacted]",
      headers: { "x-request-id": "req-1", "user-agent": "UA" },
    });
    expect(event.tags).toEqual({ request_id: "req-1", action: "renameShop" });
    expect(JSON.stringify(event)).not.toMatch(/jane|07700900123|abc"|Bearer x|a=b/);
    expect(event.extra).toEqual({
      email: "[redacted]",
      count: 3,
      nested: { note: "call [redacted]" },
    });
  });

  it("[P5-12] a click breadcrumb keeps the element, never its label, title or alt (they hold people's names)", () => {
    const message = (text: string): string | undefined =>
      scrubBreadcrumb({ category: "ui.click", message: text })?.message;
    expect(message('ul[aria-label="Jane Smith: purchase history"] > li.py-3 > p')).toBe(
      'ul[aria-label="[redacted]"] > li.py-3 > p',
    );
    expect(
      message('div > button.m-btn[aria-label="Unblock Jane "JJ" [Smith]"][type="button"]'),
    ).toBe('div > button.m-btn[aria-label="[redacted]"][type="button"]');
    expect(message('a[title="Jane Smith"] > img[alt="Jane Smith"]')).toBe(
      'a[title="[redacted]"] > img[alt="[redacted]"]',
    );
    // A field's name is ours, not the person's. A label with no end is dropped to the end.
    expect(message('input[type="text"][name="shopName"]')).toBe(
      'input[type="text"][name="shopName"]',
    );
    expect(message('button[aria-label="Unblock Jane Smi')).toBe('button[aria-label="[redacted]"]');
    // The tunnel is public: a hostile message stays quick.
    const started = performance.now();
    message('[alt="'.repeat(10_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("breadcrumbs: navigation and fetch URLs lose their tokens; console text is scrubbed", () => {
    expect(
      scrubBreadcrumb({
        category: "navigation",
        data: { from: "/sign-in", to: "/sign-in/confirm?token=abc" },
      }),
    ).toEqual({
      category: "navigation",
      data: { from: "/sign-in", to: "/sign-in/confirm?token=[redacted]" },
    });
    const fetchCrumb = scrubBreadcrumb({
      category: "fetch",
      data: { url: "/api/sign-in/confirm?token=abc", method: "POST", status_code: 500 },
    });
    expect(fetchCrumb?.data).toEqual({
      url: "/api/sign-in/confirm?token=[redacted]",
      method: "POST",
      status_code: 500,
    });
    expect(scrubBreadcrumb({ category: "console", message: "hi jane@example.com" })?.message).toBe(
      "hi [redacted]",
    );
  });
});

describe("[P0-13] security review 6: no token in stack frames, logentry, tags or exception types", () => {
  it("frame paths of an inline script (the page URL) lose their token; logentry and tags are scrubbed", () => {
    const event = scrubEvent({
      exception: {
        values: [
          {
            type: "Error for jane@example.com",
            value: "x",
            stacktrace: {
              frames: [
                {
                  filename: "https://moz.example/sign-in/confirm?token=abc",
                  abs_path: "https://moz.example/sign-in/confirm?token=abc#frag",
                  function: "f",
                },
              ],
            },
          },
        ],
      },
      logentry: { message: "failed for jane@example.com", params: ["jane@example.com"] },
      tags: { where: "x", note: "jane@example.com" },
    });
    const text = JSON.stringify(event);
    expect(text).not.toMatch(/token=abc|jane|#frag/);
    // The file's address without its query (P5-14).
    expect(text).toContain('"filename":"https://moz.example/sign-in/confirm"');
    expect(event.tags).toEqual({ where: "x", note: "[redacted]" });
  });

  it("[P3-07] a push subscription's endpoint and keys are dropped from extra data (MUST 5)", () => {
    const event = scrubEvent({
      extra: {
        endpoint: "https://fcm.googleapis.com/fcm/send/canary-endpoint",
        keys: { p256dh: "BCanary", auth: "canaryAuth" },
        statusCode: 410,
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/canary-endpoint|BCanary|canaryAuth/);
    expect(event.extra).toMatchObject({ statusCode: 410 });
  });

  it("[P4-08] a device signal's hashes are dropped from extra data (C-102)", () => {
    const event = scrubEvent({
      extra: { ipHash: "canaryIp", signal: { fp_hash: "canaryFp", browser: "Safari" }, n: 1 },
    });
    expect(JSON.stringify(event)).not.toMatch(/canaryIp|canaryFp/);
    expect(event.extra).toMatchObject({ n: 1 });
  });

  it("[P5-01] a complaint's free text under detail or details is dropped from extra data (C-314 [20])", () => {
    const event = scrubEvent({
      extra: {
        input: { about: "marketing", details: "canaryComplaint text" },
        detail: "canaryDetail",
        complaintId: "0193f3c2-7d55-7a2b-9c11-0d2c4e6f8a10",
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/canaryComplaint|canaryDetail/);
    expect(event.extra).toMatchObject({
      input: { about: "marketing" },
      complaintId: "0193f3c2-7d55-7a2b-9c11-0d2c4e6f8a10",
    });
  });

  it("[P4-08] a points request's position (lat, lng, accuracy) is dropped even as numbers (S4)", () => {
    const event = scrubEvent({
      extra: {
        lat: 53.123456,
        lng: -2.654321,
        accuracy: 31.5,
        position: { lat: 51.987654, lng: -0.123987, accuracy: 12 },
        input: { shopId: "x", latitude: 52.111111, longitude: -1.222222 },
        distanceKm: 4.2,
      },
    });
    const text = JSON.stringify(event);
    for (const n of [
      "53.123456",
      "2.654321",
      "31.5",
      "51.987654",
      "0.123987",
      "52.111111",
      "1.222222",
    ])
      expect(text).not.toContain(n);
    expect(event.extra).toMatchObject({ distanceKm: 4.2 });
  });
});

describe("[P3-12] the weekly email unsubscribe URLs lose their token (plan weekly-unsubscribe §2)", () => {
  it("[P3-12] the page and the one-click endpoint", () => {
    const token = `v1.0190a8f0-0000-7000-8000-00000000000a.0190a8f0-0000-7000-8000-00000000000b.1796634000.${"S".repeat(43)}`;
    for (const path of ["/email/weekly-unsubscribe", "/api/email/weekly-unsubscribe"]) {
      const scrubbed = scrubUrl(`https://moz.example${path}?token=${token}`);
      expect(scrubbed).toBe(`https://moz.example${path}?token=[redacted]`);
      expect(scrubText(`POST https://moz.example${path}?token=${token} failed`)).not.toContain(
        "0190a8f0",
      );
    }
  });
});

describe("[P4-03] a revealed seller number never reaches Sentry (§9 MUST 2)", () => {
  const NBSP = String.fromCharCode(0xa0);
  const NNBSP = String.fromCharCode(0x202f);
  const FORMS = [
    "07700 900123",
    "07700900123",
    "+447700900123",
    "+44 7700 900123",
    "+44 7700 900 123",
    "+44 (0)7700 900123",
    "0044 7700 900123",
    "07700-900-123",
    "07700.900.123",
    "(07700) 900123",
    `07700${NBSP}900123`,
    `+44${NNBSP}7700${NNBSP}900123`,
  ];
  const DIGITS = /7700\s?900|900\s?123/;

  it("free text: national, spaced and E.164 UK numbers are all scrubbed", () => {
    for (const form of FORMS) {
      const out = scrubText(`Call ${form} now`);
      expect(out, form).toBe("Call [redacted] now");
      expect(out, form).not.toMatch(DIGITS);
    }
  });

  it("a click breadcrumb on the tel: link or the copy button keeps no number (attributes, href, data)", () => {
    for (const form of FORMS) {
      const crumb = scrubBreadcrumb({
        category: "ui.click",
        message: `div.seller-card > a.reveal-call[aria-label="Call ${form}"][title="${form}"]`,
        data: { href: `tel:${form.replace(/\s/g, "")}`, e164: "+447700900123", display: form },
      });
      expect(JSON.stringify(crumb), form).not.toMatch(DIGITS);
      expect(crumb?.message, form).toContain("[redacted]");
    }
  });

  it("an event's message, exception, extra and breadcrumbs lose the number in every form", () => {
    const event = scrubEvent({
      message: "revealed 07700 900123",
      exception: { values: [{ type: "Error", value: "copy failed for +44 7700 900123" }] },
      extra: { note: "07700900123", nested: { text: "tel:+447700900123" } },
      breadcrumbs: [{ category: "ui.input", message: 'input[name="+44 (0)7700 900123"]' }],
    });
    expect(JSON.stringify(event)).not.toMatch(DIGITS);
  });

  it("an ordinary price, date, count or request id is kept (fewer than 10 digits, or a uuid)", () => {
    expect(scrubText("£120.00 on 11 Dec 2026, 20 reveals")).toBe(
      "£120.00 on 11 Dec 2026, 20 reveals",
    );
    const id = "0b9a3c4e-1f2d-4a5b-8c6d-7e8f9a0b1c2d";
    expect(scrubText(`request ${id}`)).toBe(`request ${id}`);
  });
});

describe("[DI-02] numbers from the demo countries", () => {
  // One per demo country, then the same Saudi and Pakistani numbers in Arabic-Indic and full-width digits.
  const NUMBERS = [
    "+966 50 123 4567",
    "0501234567",
    "+91 98765 43210",
    "98765 43210",
    "+923012345678",
    "0301 2345678",
    "\u0660\u0665\u0660 \u0661\u0662\u0663 \u0664\u0665\u0666\u0667",
    "\u06F0\u06F3\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8",
    "\uFF0B\uFF19\uFF16\uFF16\uFF15\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17",
  ];

  // DI-02 security review LOW-1: a Saudi mobile typed without its 0 has nine digits, joined or separated.
  const SAUDI_WITHOUT_ZERO = [
    "501234567",
    "50 123 4567",
    "50-123-4567",
    "(50) 123 4567",
    "\u0665\u0660 \u0661\u0662\u0663 \u0664\u0665\u0666\u0667",
    "\u06F5\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7",
    "\uFF15\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17",
  ];

  it("are scrubbed from free text, in any script's digits", () => {
    for (const n of NUMBERS) expect(scrubText(`Call ${n} now`), n).toBe("Call [redacted] now");
  });

  it("[P5-14] a Saudi mobile without its 0 is scrubbed too, joined or separated", () => {
    for (const n of SAUDI_WITHOUT_ZERO)
      expect(scrubText(`Call ${n} now`), n).toBe("Call [redacted] now");
  });

  it("[P5-14] shorter numbers starting with 5, dates, times and amounts stay readable", () => {
    for (const text of [
      "£5,012,345.67 at 05:12",
      "5 Dec 2026, 50 of 1234 rows in 567 ms",
      "at 2026-12-23T10:30:59.512Z",
      "shop 50-1234, step 5",
    ])
      expect(scrubText(text), text).toBe(text);
  });

  it("[P5-14] other dashes and slashes between the digits don't hide a number", () => {
    for (const sep of ["\u2010", "\u2011", "\u2013", "\u2014", "\u2212", " \u2013 ", "/"])
      for (const parts of [
        ["07700", "900123"],
        ["+44", "7700", "900", "123"],
        ["50", "123", "4567"],
      ]) {
        const n = parts.join(sep);
        expect(scrubText(`Call ${n} now`), n).toBe("Call [redacted] now");
      }
  });

  it("[P5-14] dates with slashes stay readable, with a time or a range too, and a number beside one doesn't", () => {
    for (const text of [
      "due 23/12/2026",
      "due 23/12/2026 10:30",
      "due 2026/12/23 10:30",
      "5/12/2026 10:30, 1/2 done",
      "10:30\u201311:45, 2025\u20132026",
    ])
      expect(scrubText(text), text).toBe(text);
    expect(scrubText("23/12/2026 07700 900123")).not.toMatch(/7700|900123/);
  });

  it("[P5-14] a full-width hyphen doesn't hide a number, and a search for a number leaves the URL", () => {
    expect(scrubText("Call \uFF10\uFF17\uFF17\uFF10\uFF10\uFF0D900123 now")).toBe(
      "Call [redacted] now",
    );
    for (const url of ["/market?q=07700%20900123", "/market?q=07700+900123"])
      expect(scrubUrl(url), url).not.toMatch(/7700|900123/);
  });

  it("[P5-14] long text without spaces is scrubbed in time that grows with its length only", () => {
    for (const part of ["1/", "a.", "?", "?a", "&b", "a@", "+", "a-"]) {
      const text = part.repeat(50_000);
      const start = process.cpuUsage(); // CPU time: a busy laptop stretches the clock (KI-396)
      scrubText(text);
      const { user, system } = process.cpuUsage(start);
      expect((user + system) / 1_000, part).toBeLessThan(1_000);
    }
  });
});
