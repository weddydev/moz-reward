import "server-only";
import { Link } from "@react-email/components";
import { z } from "zod";
import { weeklyEmailRangeLabel } from "@/lib/weekly-owner-email";
import { defineEmailTemplate, fitSubject, name } from "../define";
import { Cta, EMAIL_COLOURS, Facts, Para, Rule } from "../layout";

/**
 * The weekly owner email (P3-12; PRODUCT §10, ARCHITECTURE §10): Mondays from 09:00 UK, last week's KPIs for one
 * shop with the P2-07 definitions (Analytics page), and the suggestions waiting. Budget class `weekly`: the first
 * mail held back near the cap (deferred to 09:00 the next day, dropped when the next Monday's batch is due).
 * A service report to the shop's owner about their own shop, not marketing; the Settings toggle turns it off
 * (COMPLIANCE §3, C-131) and every mail links to it.
 */
const count = z.number().int().min(0).max(10_000_000);
const gb = (n: number): string => n.toLocaleString("en-GB");
const plural = (n: number, one: string, many: string): string => `${gb(n)} ${n === 1 ? one : many}`;

export const weeklyOwner = defineEmailTemplate({
  kind: "transactional",
  budget: "weekly_owner_email",
  personal: ["shopName"],
  props: z
    .object({
      shopName: name,
      /** The Monday (UK) the reported week starts on. */
      weekOf: z.iso.date(),
      visits: count,
      /** Gold issued: earn + bonus less reversals, so a week of reversals can be negative. */
      gold: z.number().int().min(-10_000_000).max(10_000_000),
      redeemed: count,
      joins: count,
      repeatPercent: z.number().int().min(0).max(100),
      claims: count,
      suggestionsWaiting: count,
    })
    .strict(),
  subject: (p) => fitSubject((n) => `${n}: your week on Moz Rewards`, p.shopName),
  preview: (p) =>
    `${weeklyEmailRangeLabel(p.weekOf)}: ${plural(p.visits, "visit", "visits")}, ${plural(p.joins, "new member", "new members")}.`,
  heading: (p) => `Your week at ${p.shopName}`,
  reason: "You get this weekly summary as an owner of a shop on Moz Rewards.",
  Content: (p) => (
    <>
      <Para>Here&apos;s how {weeklyEmailRangeLabel(p.weekOf)} went on Moz Rewards.</Para>
      <Facts
        rows={[
          ["Visits", gb(p.visits)],
          ["Gold issued", gb(p.gold)],
          ["Rewards redeemed", gb(p.redeemed)],
          ["New members", gb(p.joins)],
          ["Repeat visitors", `${String(p.repeatPercent)}%`],
          ["Offers claimed", gb(p.claims)],
        ]}
      />
      {p.suggestionsWaiting > 0 ? (
        <Para>
          {plural(p.suggestionsWaiting, "suggestion is", "suggestions are")} waiting in your
          Suggestions inbox.
        </Para>
      ) : null}
      <Cta href={`${p.appUrl}/dashboard/analytics`} label="See your analytics" />
      {p.suggestionsWaiting > 0 ? (
        <Para small>
          Review suggestions:{" "}
          <Link href={`${p.appUrl}/dashboard/suggestions`} style={{ color: EMAIL_COLOURS.brand }}>
            Suggestions inbox
          </Link>
        </Para>
      ) : null}
      <Rule />
      <Para small>
        Don&apos;t want this weekly email? Turn it off in{" "}
        <Link href={`${p.appUrl}/dashboard/settings`} style={{ color: EMAIL_COLOURS.brand }}>
          your shop&apos;s Settings
        </Link>
        .
      </Para>
    </>
  ),
});
