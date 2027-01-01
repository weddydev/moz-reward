import { describe, expect, it } from "vitest";
import { contrast, parseHex } from "@/styles/contrast";
import { BUDGET_CLASS, EMAIL_BUDGET_KINDS } from "./budget";
import { link, SUBJECT_MAX } from "./define";
import { EMAIL_COLOURS, EMAIL_CONTRAST_PAIRS } from "./layout";
import { EMAIL_TEMPLATE_IDS, EMAIL_TEMPLATES, type EmailTemplateId } from "./registry";
import { EmailLinkError, emailLinks, renderEmail } from "./render";
import { emailSamples } from "./samples";

const LOCAL = "http://localhost:3000";
const STAGING = "https://staging.moz-rewards.example";

describe("[P2-11] every email template renders (HTML + plain-text snapshots)", () => {
  // https in the committed snapshots: SAST flags plain-http links in HTML files.
  const SNAP = "https://app.moz-rewards.example";
  const samples = emailSamples(SNAP);
  it.each(EMAIL_TEMPLATE_IDS)("%s", async (id) => {
    const r = await renderEmail(id, samples[id] as never, { appUrl: SNAP });
    await expect(`Subject: ${r.subject}\n\n${r.text}\n`).toMatchFileSnapshot(
      `./__snapshots__/${id}.txt`,
    );
    await expect(r.html).toMatchFileSnapshot(`./__snapshots__/${id}.html`);
    expect(r.html).toContain('<html dir="ltr" lang="en-GB">');
    expect(r.text.trim().length).toBeGreaterThan(20);
  });
});

describe("[P2-11] the template registry stays inside the email budget (ARCHITECTURE §10)", () => {
  it("every template names a budget-list kind and is transactional (no marketing email at launch)", () => {
    for (const id of EMAIL_TEMPLATE_IDS) {
      const def = EMAIL_TEMPLATES[id];
      expect(EMAIL_BUDGET_KINDS, id).toContain(def.budget);
      expect(BUDGET_CLASS[def.budget], id).toBeDefined();
      expect(def.kind, id).toBe("transactional");
    }
  });

  it("customer loyalty events and marketing have no template (in-app + push only)", () => {
    const forbidden =
      /request-expired|expiry-warning|points-expiry|reversal|reversed|programme|loyalty|offer|announcement|marketing/;
    for (const id of EMAIL_TEMPLATE_IDS) expect(id).not.toMatch(forbidden);
  });

  it("[P3-12] the only weekly mail is the owner email, on its own budget kind (shed first near the cap)", () => {
    const weekly = EMAIL_TEMPLATE_IDS.filter((id) => /weekly/.test(id));
    expect(weekly).toEqual(["weekly-owner"]);
    expect(EMAIL_TEMPLATES["weekly-owner"].budget).toBe("weekly_owner_email");
    expect(BUDGET_CLASS.weekly_owner_email).toBe("weekly");
  });

  it("the React-free id list (ids.ts) is exactly the registry", () => {
    expect([...EMAIL_TEMPLATE_IDS].sort()).toEqual(Object.keys(EMAIL_TEMPLATES).sort());
  });

  it("the templates the brief lists all exist", () => {
    const required: EmailTemplateId[] = [
      "magic-link",
      "staff-invite",
      "application-received",
      "application-rejected",
      "shop-activated",
      "invoice-issued",
      "shop-status-changed",
      "plan-reminder",
      "data-export-ready",
      "deletion-confirmed",
      "account-recovery-notice",
      "staff-lockout",
    ];
    for (const id of required) expect(EMAIL_TEMPLATE_IDS).toContain(id);
  });
});

describe("[P5-14] mail with a one-time link says so (it keeps Resend to the end of its share)", () => {
  it.each(EMAIL_TEMPLATE_IDS)("%s", async (id) => {
    const { html } = await renderEmail(id, emailSamples(STAGING)[id] as never, { appUrl: STAGING });
    // The samples' own token; the weekly email's unsubscribe link signs nobody in.
    const carriesOne = /href="[^"]*(sample-token|\/export\/sample)/.test(html);
    expect(EMAIL_TEMPLATES[id].secretLink === true).toBe(carriesOne);
  });

  // A new template's sample may lack `sample-token`, and the test above would then pass: its author has to decide.
  it("every template with a link among its props says true or false itself", () => {
    const samples = emailSamples(STAGING);
    const silent = EMAIL_TEMPLATE_IDS.filter((id) => {
      const { props, secretLink } = EMAIL_TEMPLATES[id];
      const takesLink =
        Object.values<unknown>(props.shape).includes(link) ||
        Object.values<unknown>(samples[id]).some(
          (v) => typeof v === "string" && /^https?:/.test(v),
        );
      return takesLink && secretLink === undefined;
    });
    expect(silent).toEqual([]);
  });
});

describe("[P2-11] links use the environment's APP_URL", () => {
  it("every link in every template starts with a staging APP_URL; none points at localhost", async () => {
    const samples = emailSamples(STAGING);
    for (const id of EMAIL_TEMPLATE_IDS) {
      const r = await renderEmail(id, samples[id] as never, { appUrl: STAGING });
      const links = emailLinks(r.html);
      expect(links.length, id).toBeGreaterThan(0); // the footer links home at least
      for (const href of links) expect(href.startsWith(STAGING), `${id}: ${href}`).toBe(true);
      expect(r.html, id).not.toContain("localhost");
      expect(r.text, id).not.toContain("localhost");
    }
  });

  it("a link to another origin is refused, not sent", async () => {
    await expect(
      renderEmail("magic-link", { url: "https://evil.example/verify?token=x" }, { appUrl: LOCAL }),
    ).rejects.toBeInstanceOf(EmailLinkError);
    // A look-alike host that merely starts with the app's host is another origin too.
    await expect(
      renderEmail("magic-link", { url: `${STAGING}.evil.example/verify` }, { appUrl: STAGING }),
    ).rejects.toBeInstanceOf(EmailLinkError);
  });
});

describe("[P2-11] no personal data beyond what each mail needs", () => {
  it("props are strict: an extra field (e.g. an email address) is refused", async () => {
    await expect(
      renderEmail("staff-lockout", { reason: "password", email: "someone@example.com" } as never, {
        appUrl: LOCAL,
      }),
    ).rejects.toThrow();
  });

  /**
   * The one exception (P2-13 plan §4 [17]): the "email changed" notice to the OLD address names the new one masked
   * (`a***@example.com`), so the owner recognises it or knows it wasn't them. Its schema refuses a full address.
   */
  const MASKED: Readonly<Record<string, string>> = { "account-email-changed": "newEmailMasked" };

  it("no template takes an email address, phone number, postal address or birthday", () => {
    for (const id of EMAIL_TEMPLATE_IDS) {
      const keys = Object.keys(EMAIL_TEMPLATES[id].props.shape);
      for (const key of keys) {
        if (MASKED[id] === key) continue;
        expect(key, `${id}.${key}`).not.toMatch(/email|phone|postcode|address|birth|dob/i);
      }
    }
  });

  it("[P2-13] the masked new address is refused unless it is masked", async () => {
    await expect(
      renderEmail(
        "account-email-changed",
        { to: "old", newEmailMasked: "aisha.khan@example.com" },
        { appUrl: LOCAL },
      ),
    ).rejects.toThrow();
  });

  it("the personal fields are listed per template and are names only", () => {
    const allowed = new Set(["firstName", "shopName", "businessName", "inviterName"]);
    for (const id of EMAIL_TEMPLATE_IDS) {
      for (const field of EMAIL_TEMPLATES[id].personal) {
        if (MASKED[id] === field) continue;
        expect(allowed, `${id}.${field}`).toContain(field);
      }
    }
  });

  it("no rendered sample contains an address-like or phone-like string", async () => {
    const samples = emailSamples(LOCAL);
    for (const id of EMAIL_TEMPLATE_IDS) {
      const r = await renderEmail(id, samples[id] as never, { appUrl: LOCAL });
      expect(r.text, id).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(r.text, id).not.toMatch(/(?:\+44|\b0)7\d{3}\s?\d{6}\b/);
    }
  });
});

describe("[P2-11] names with HTML or emoji, long names in subjects", () => {
  it("[P5-14] every template with a name escapes < and > in it (a profile name may hold them)", async () => {
    const samples = emailSamples(LOCAL);
    const NAME = '<b>Ana</b> <img src=x onerror="alert(1)">';
    const tested = new Set<string>();
    for (const id of EMAIL_TEMPLATE_IDS) {
      for (const field of EMAIL_TEMPLATES[id].personal) {
        if (!/Name$/.test(field)) continue; // the one other field is a masked address with its own format
        const props = { ...(samples[id] as object), [field]: NAME };
        const r = await renderEmail(id, props as never, { appUrl: LOCAL });
        expect(r.html, `${id}.${field}`).not.toMatch(/<b>Ana|<img src=x/);
        expect(r.html, `${id}.${field}`).toContain("&lt;b&gt;Ana&lt;/b&gt;");
        expect(r.text, `${id}.${field}`).toContain(NAME);
        tested.add(field);
      }
    }
    expect([...tested].sort()).toEqual(["businessName", "firstName", "inviterName", "shopName"]);
  });

  it("a name with HTML is escaped in the HTML part and shown as text", async () => {
    const r = await renderEmail(
      "staff-invite",
      {
        url: `${LOCAL}/staff/invite#t=x`,
        shopName: 'Café <img src=x onerror="alert(1)"> 🍰',
        role: "staff",
        inviterName: "<script>alert(1)</script> Sam",
      },
      { appUrl: LOCAL },
    );
    expect(r.html).not.toContain("<img src=x");
    expect(r.html).not.toContain("<script>");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("🍰");
  });

  it("a very long shop name is cut at a word with an ellipsis; every subject ≤ 78 characters", async () => {
    const long =
      "The Extraordinarily Long Named Artisan Bakery and Coffee Roastery of Greater Manchester";
    const r = await renderEmail(
      "staff-invite",
      { url: `${LOCAL}/staff/invite#t=x`, shopName: long, role: "staff", inviterName: "Sam" },
      { appUrl: LOCAL },
    );
    expect(r.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(r.subject).toMatch(/^You're invited to join The Extraordinarily .*\w… on Moz Rewards$/);
    for (const id of ["plan-reminder", "shop-status-changed", "shop-activated"] as const) {
      const sample = { ...emailSamples(LOCAL)[id], shopName: long };
      const s = (await renderEmail(id, sample as never, { appUrl: LOCAL })).subject;
      expect(s.length, id).toBeLessThanOrEqual(SUBJECT_MAX);
      expect(s, id).toContain("…");
    }
  });
});

describe("[P2-11] mails an anonymous visitor can trigger carry none of their text in the subject (SR-M2)", () => {
  it.each(["application-received", "application-rejected"] as const)("%s", async (id) => {
    const sample = emailSamples(LOCAL)[id];
    const marked = { ...sample, firstName: "Zzqx", businessName: "Qqzx Bakery" };
    const r = await renderEmail(id, marked as never, { appUrl: LOCAL });
    expect(r.subject).not.toMatch(/Zzqx|Qqzx/);
  });
});

describe("[P2-10] plan reminder names the date", () => {
  it("[P2-10] says the day the plan ends, never 'tomorrow' (a catch-up on the expiry day itself stays true)", async () => {
    for (const daysBefore of [14, 7, 1] as const) {
      const r = await renderEmail(
        "plan-reminder",
        { shopName: "The Copper Kettle", expiresOn: "2027-08-31", daysBefore },
        { appUrl: LOCAL },
      );
      expect(r.subject, String(daysBefore)).toBe(
        "The Copper Kettle: your Moz Rewards plan ends on 31 Aug 2027",
      );
      expect(r.html, String(daysBefore)).toContain("Your plan ends on 31 Aug 2027");
      expect(r.text, String(daysBefore)).not.toMatch(/tomorrow|in \d+ days/);
    }
  });
});

describe("[P2-12] shop status email", () => {
  it("has a suspended, a restored and a closed variant; none carries an admin's reason", async () => {
    const base = emailSamples(LOCAL)["shop-status-changed"];
    const out = await Promise.all(
      (["suspended", "restored", "closed"] as const).map((status) =>
        renderEmail(
          "shop-status-changed",
          { ...base, status, redeemUntil: status === "closed" ? base.redeemUntil : null },
          { appUrl: LOCAL },
        ),
      ),
    );
    expect(out.map((r) => r.subject)).toEqual([
      "The Copper Kettle has been suspended on Moz Rewards",
      "The Copper Kettle has been restored on Moz Rewards",
      "The Copper Kettle has been closed on Moz Rewards",
    ]);
    expect(out[1]?.text).toContain("suspended time added back");
    expect(out[2]?.text).toContain("1 Jan 2027");
  });
});

describe("[P2-11] readable in dark-mode clients", () => {
  it("declares a light colour scheme and sets text colour with its own background", async () => {
    const r = await renderEmail("plan-reminder", emailSamples(LOCAL)["plan-reminder"], {
      appUrl: LOCAL,
    });
    expect(r.html).toContain('<meta name="color-scheme" content="light"/>');
    expect(r.html).toContain('<meta name="supported-color-schemes" content="light"/>');
    for (const p of r.html.match(/<(?:p|h1)\s[^>]*>/g) ?? []) {
      expect(p, p).toMatch(/[;"]color:#/);
      expect(p, p).toMatch(/background-color:#/);
    }
  });

  it.each(EMAIL_CONTRAST_PAIRS)("$use: $fg on $bg ≥ 4.5:1", ({ fg, bg }) => {
    expect(
      contrast(parseHex(EMAIL_COLOURS[fg]), parseHex(EMAIL_COLOURS[bg])),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("[P3-12] the weekly owner email's one-click unsubscribe (plan weekly-unsubscribe §3, §6)", () => {
  const token = `v1.0190a8f0-0000-7000-8000-00000000000a.0190a8f0-0000-7000-8000-00000000000b.1796634000.${"S".repeat(43)}`;
  const weekly = { ...emailSamples(STAGING)["weekly-owner"], unsubscribeToken: token };

  it("[P3-12] carries the RFC 8058 headers to the POST endpoint and a footer link to the confirm page", async () => {
    const r = await renderEmail("weekly-owner", weekly, { appUrl: STAGING });
    expect(r.headers).toEqual({
      "List-Unsubscribe": `<${STAGING}/api/email/weekly-unsubscribe?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    const links = emailLinks(r.html);
    expect(links).toContain(`${STAGING}/email/weekly-unsubscribe?token=${token}`);
    expect(links).toContain(`${STAGING}/dashboard/settings`);
  });

  it("[P3-12] no other template sends extra headers", async () => {
    const samples = emailSamples(STAGING);
    for (const id of EMAIL_TEMPLATE_IDS.filter((t) => t !== "weekly-owner")) {
      const r = await renderEmail(id, samples[id] as never, { appUrl: STAGING });
      expect(r.headers, id).toBeUndefined();
    }
  });

  it("[P3-12] a token off the signed shape is refused by the props schema", async () => {
    for (const bad of ["", "abc", `${token}>`, `${token}\r\nBcc: x@example.test`]) {
      await expect(
        renderEmail("weekly-owner", { ...weekly, unsubscribeToken: bad }, { appUrl: STAGING }),
      ).rejects.toThrow();
    }
  });
});
