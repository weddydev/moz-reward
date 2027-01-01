import type { BadgeTone } from "@/components/ui/Badge";
import { formatIsoDay } from "@/lib/format-date";
import type { FraudResolution } from "@/lib/fraud/flags";
import { FRAUD_LIMITS, FRAUD_RULES, type FraudRule } from "@/lib/fraud/rules";

/**
 * The fraud monitor's words and URL state (P4-08 plan §6; PRODUCT §16 "Fraud monitor"): a label and a plain
 * explanation per rule, the evidence numbers in words, the status a flag reads as (pending states and
 * `action_failed` included, design check M8), and the list's filters as URL parameters. Pure and client-safe (the
 * list's cards and the detail's actions use it), for its unit test. Evidence holds ids and numbers only (plan §2), so
 * nothing here can show a name, an email, a phone number or a place.
 */

export type FlagStatusKey = "open" | "dismissed" | "confirmed";
export type FlagSeverityKey = "low" | "medium" | "high";

export const FLAG_STATUS_TABS: readonly FlagStatusKey[] = ["open", "dismissed", "confirmed"];
export const FLAG_SEVERITIES: readonly FlagSeverityKey[] = ["high", "medium", "low"];

export const STATUS_TAB_LABEL: Record<FlagStatusKey, string> = {
  open: "Open",
  dismissed: "Dismissed",
  confirmed: "Confirmed",
};

export const SEVERITY: Record<FlagSeverityKey, { label: string; tone: BadgeTone }> = {
  high: { label: "High", tone: "danger" },
  medium: { label: "Medium", tone: "warning" },
  low: { label: "Low", tone: "neutral" },
};

const RULES: Record<FraudRule, { label: string; explain: string }> = {
  [FRAUD_RULES.awardOverShopAverage]: {
    label: "Award far above the shop's average",
    explain: `One award was more than ${String(FRAUD_LIMITS.shopAverageMultiple)} times the shop's average award over the last ${String(FRAUD_LIMITS.shopAverageWindowDays)} days.`,
  },
  [FRAUD_RULES.customerDailyAwards]: {
    label: "Many awards to one customer in a day",
    explain: `One customer got more than ${String(FRAUD_LIMITS.customerDailyAwards)} awards in one UK day, across all shops.`,
  },
  [FRAUD_RULES.staffCustomerWeekly]: {
    label: "One team member, one customer, many awards",
    explain: `One team member awarded the same customer more than ${String(FRAUD_LIMITS.staffCustomerWeekly)} times in one week at one shop.`,
  },
  [FRAUD_RULES.awardSameDevice]: {
    label: "Award to an account seen on the team's device",
    explain:
      "The customer's account was seen on the same device as the team member who approved or passed on the award.",
  },
  [FRAUD_RULES.awardToTeamMember]: {
    label: "Award to a team member's own account",
    explain:
      "The award went to the customer account of someone on the shop's team, approved by another team member.",
  },
  [FRAUD_RULES.deviceManyAccounts]: {
    label: "Many accounts on one device",
    explain: `More than ${String(FRAUD_LIMITS.deviceAccounts)} customer accounts signed in on one device in a month.`,
  },
  [FRAUD_RULES.deviceSignalCap]: {
    label: "Too many new devices in a day",
    explain: `One account reached the limit of ${String(FRAUD_LIMITS.deviceSignalDailyCap)} new device records in one UK day.`,
  },
  [FRAUD_RULES.gameScoreImplausible]: {
    label: "Game score failed its checks",
    explain:
      "A Stack the Gold score was refused: it was too fast, replayed, or didn't match the game the server started.",
  },
  [FRAUD_RULES.gameScorePattern]: {
    label: "Game score with a machine-like pattern",
    explain: "A Stack the Gold game had far more perfect drops than a person usually manages.",
  },
  [FRAUD_RULES.referralUnknownCode]: {
    label: "Referral with an unknown code",
    explain: "A new member joined with a referral code that doesn't exist.",
  },
  [FRAUD_RULES.referralOtherShop]: {
    label: "Referral code from another shop",
    explain: "A new member joined with a referral code that belongs to a different shop.",
  },
  [FRAUD_RULES.referralSelf]: {
    label: "Self-referral",
    explain: "A member tried to use their own referral code.",
  },
  [FRAUD_RULES.referralSameDevice]: {
    label: "Referral from the same device",
    explain: "The friend and the member who invited them were seen on the same device.",
  },
  [FRAUD_RULES.referralAwardReversed]: {
    label: "Referral award reversed",
    explain:
      "The visit that qualified a referral was reversed; the referral bonuses stay, so check them.",
  },
  [FRAUD_RULES.referralVelocity]: {
    label: "Many referrals in a day",
    explain: "One member's referrals qualified unusually fast in one UK day.",
  },
  [FRAUD_RULES.requestFarFromShop]: {
    label: "Request made far from the shop",
    explain:
      "The customer chose to add their location to a points request, and it was far from the shop.",
  },
};

const isRule = (rule: string): rule is FraudRule => Object.hasOwn(RULES, rule);

/** The rules, in the order the filter lists them. */
export const RULE_OPTIONS: ReadonlyArray<{ value: FraudRule; label: string }> = (
  Object.keys(RULES) as FraudRule[]
).map((value) => ({ value, label: RULES[value].label }));

export const ruleLabel = (rule: string): string => (isRule(rule) ? RULES[rule].label : rule);
export const ruleExplain = (rule: string): string =>
  isRule(rule) ? RULES[rule].explain : "A rule this version of the monitor doesn't know.";

/**
 * The pending states (the worker acts next) and `action_failed` read as what they are (plan §6); every terminal
 * outcome reads `closed` (P4-C close design review L4).
 */
const RESOLUTION: Record<FraudResolution, { label: string; tone: BadgeTone }> = {
  dismissed: { label: "Dismissed", tone: "closed" },
  no_action: { label: "Confirmed, no action", tone: "closed" },
  customer_suspended: { label: "Customer suspended", tone: "closed" },
  shop_contacted: { label: "Shop contacted", tone: "closed" },
  reversal_requested: { label: "Reversal in progress", tone: "business" },
  staff_suspension_requested: { label: "Suspension in progress", tone: "business" },
  void_requested: { label: "Void in progress", tone: "business" },
  reversed: { label: "Award reversed", tone: "closed" },
  staff_suspended: { label: "Team member suspended", tone: "closed" },
  session_voided: { label: "Game voided", tone: "closed" },
  action_failed: { label: "Action failed", tone: "warning" },
};

export function flagStatus(
  status: string,
  resolution: FraudResolution | null,
): { label: string; tone: BadgeTone } {
  if (resolution) return RESOLUTION[resolution];
  if (status === "open") return { label: "Open", tone: "open" };
  return { label: status === "dismissed" ? "Dismissed" : "Confirmed", tone: "closed" };
}

/** What a failed action was trying to do (the detail's "Action failed" note). */
export const FAILED_ACTION: Partial<Record<FraudResolution, string>> = {
  reversal_requested: "reversing the award",
  staff_suspension_requested: "suspending the team member",
  void_requested: "voiding the game",
  shop_contacted: "sending the message to the shop",
};

export const REVERSAL_REASON_OPTIONS = [
  { value: "refund", label: "Refund" },
  { value: "mistake", label: "Mistaken award" },
  { value: "wrong_customer", label: "Wrong customer" },
  { value: "other", label: "Other" },
] as const;
export type ReversalReasonValue = (typeof REVERSAL_REASON_OPTIONS)[number]["value"];

// ── evidence in words ───────────────────────────────────────────────────────────────────────────────────────────

type Details = Readonly<Record<string, string | number>>;

const count = new Intl.NumberFormat("en-GB");
const n = (d: Details, key: string): number | null => {
  const v = d[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const s = (d: Details, key: string): string | null => {
  const v = d[key];
  return typeof v === "string" ? v : null;
};
const plural = (value: number, one: string, many: string): string =>
  `${count.format(value)} ${value === 1 ? one : many}`;
const day = (d: Details, key: string): string | null => {
  const v = s(d, key);
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatIsoDay(v) : null;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (d: Details, key: string): string | null => {
  const v = s(d, key);
  const m = v ? /^(\d{4})-(\d{2})$/.exec(v) : null;
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ""} ${m[1] ?? ""}` : null;
};

const SIGNAL: Record<string, string> = {
  "ip+ua": "the same network and browser at sign-in",
  "browser+ip": "the same browser and network",
  "fp+ip": "the same device fingerprint and network",
};
const PARTY: Record<string, string> = {
  approver: "the team member who approved it",
  router: "the team member who passed it on",
  "approver+router": "both team members on the award",
};
const GAME_REASON: Record<string, string> = {
  malformed: "the score's data was malformed",
  expired: "it was sent after the game's time limit",
  clock: "it was sent sooner than the game could have lasted",
  spawn_guard: "bars were dropped faster than they appear",
  too_fast: "the score came too fast for its length",
  burst: "the drops came in a machine-like burst",
  replay: "the game was already scored",
  seed_mismatch: "it didn't match the game the server started",
  unknown_session: "the game wasn't one the server started for this player",
  resubmitted: "a scored game was sent again",
};

/**
 * The flag's evidence as short lines (plan §6: "1,200 gold · shop average 150 over 30 days · 8.0×"). A key a rule
 * should have but doesn't (an older flag) drops its part, never the screen.
 */
export function evidenceLines(rule: string, details: Details): string[] {
  const parts = (...xs: Array<string | null | false>): string =>
    xs.filter((x): x is string => typeof x === "string" && x !== "").join(" · ");
  switch (rule) {
    case FRAUD_RULES.awardOverShopAverage: {
      const gold = n(details, "gold");
      const awards = n(details, "windowAwards");
      const total = n(details, "windowGold");
      const ratio = n(details, "ratio");
      const average = awards && total !== null ? Math.round(total / awards) : null;
      return [
        parts(
          gold !== null && `${count.format(gold)} gold`,
          average !== null &&
            `shop average ${count.format(average)} over ${String(FRAUD_LIMITS.shopAverageWindowDays)} days`,
          ratio !== null && `${ratio.toFixed(1)}×`,
        ),
        awards !== null ? `Average taken from ${plural(awards, "award", "awards")}.` : "",
      ].filter(Boolean);
    }
    case FRAUD_RULES.customerDailyAwards: {
      const awards = n(details, "awards");
      const on = day(details, "ukDay");
      return awards === null
        ? []
        : [
            `${plural(awards, "award", "awards")} to this customer${on ? ` on ${on}` : ""} (the limit is ${String(FRAUD_LIMITS.customerDailyAwards)})`,
          ];
    }
    case FRAUD_RULES.staffCustomerWeekly: {
      const awards = n(details, "awards");
      const from = day(details, "weekStart");
      const party = s(details, "party");
      return [
        awards === null
          ? ""
          : `${plural(awards, "award", "awards")} by one team member to this customer${from ? ` in the week from ${from}` : ""} (the limit is ${String(FRAUD_LIMITS.staffCustomerWeekly)})`,
        party === "router" ? "The team member passed the requests on to be approved." : "",
      ].filter(Boolean);
    }
    case FRAUD_RULES.awardSameDevice: {
      const matches = n(details, "matches");
      const signal = SIGNAL[s(details, "signal") ?? ""];
      const party = PARTY[s(details, "party") ?? ""];
      const outside = n(details, "outsideShop");
      return [
        parts(
          matches !== null && plural(matches, "shared device record", "shared device records"),
          signal ? `matched on ${signal}` : null,
        ),
        party ? `Seen with ${party}.` : "",
        outside === 0 ? "Seen in the shop only (it may be the shop's Wi-Fi)." : "",
      ].filter(Boolean);
    }
    case FRAUD_RULES.awardToTeamMember:
      return [
        s(details, "teamRole") === "owner"
          ? "The customer account is the shop owner's."
          : "The customer account belongs to a team member.",
      ];
    case FRAUD_RULES.deviceManyAccounts: {
      const accounts = n(details, "accounts");
      const m = month(details, "ukMonth");
      const kind = s(details, "keyKind") === "fp" ? "device" : "browser and network";
      return accounts === null
        ? []
        : [
            `${plural(accounts, "customer account", "customer accounts")} on one ${kind}${m ? ` in ${m}` : ""}`,
          ];
    }
    case FRAUD_RULES.deviceSignalCap: {
      const rows = n(details, "rows");
      const on = day(details, "ukDay");
      return rows === null
        ? []
        : [`${plural(rows, "new device record", "new device records")}${on ? ` on ${on}` : ""}`];
    }
    case FRAUD_RULES.gameScoreImplausible: {
      const score = n(details, "score");
      const ms = n(details, "gameMs");
      const drops = n(details, "drops");
      const why = GAME_REASON[s(details, "reason") ?? ""];
      return [
        parts(
          score !== null && `Score ${count.format(score)}`,
          ms !== null && `${(ms / 1000).toFixed(1)} s`,
          drops !== null && plural(drops, "drop", "drops"),
        ),
        why ? `Refused because ${why}.` : "",
      ].filter(Boolean);
    }
    case FRAUD_RULES.gameScorePattern: {
      const perfects = n(details, "perfects");
      const drops = n(details, "drops");
      const score = n(details, "score");
      return [
        parts(
          perfects !== null &&
            drops !== null &&
            `${count.format(perfects)} perfect drops of ${count.format(drops)}`,
          score !== null && `score ${count.format(score)}`,
        ),
      ].filter(Boolean);
    }
    case FRAUD_RULES.referralSameDevice: {
      const matches = n(details, "matches");
      const signal = SIGNAL[s(details, "signal") ?? ""];
      return [
        parts(
          matches !== null && plural(matches, "shared device record", "shared device records"),
          signal ? `matched on ${signal}` : null,
        ),
      ].filter(Boolean);
    }
    case FRAUD_RULES.referralVelocity: {
      const qualified = n(details, "qualified");
      const on = day(details, "ukDay");
      return qualified === null
        ? []
        : [`${plural(qualified, "referral", "referrals")} qualified${on ? ` on ${on}` : ""}`];
    }
    case FRAUD_RULES.requestFarFromShop: {
      const km = n(details, "distanceKm");
      return km === null ? [] : [`Request made ${km.toFixed(1)} km from the shop`];
    }
    default:
      return [];
  }
}

// ── list URL state ──────────────────────────────────────────────────────────────────────────────────────────────

type Param = string | string[] | undefined;
const first = (v: Param): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,400}$/;

const realDay = (v: string): boolean => {
  if (!ISO_DAY.test(v)) return false;
  const at = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v;
};

export type FraudForm = {
  status: FlagStatusKey;
  severity: FlagSeverityKey | "";
  rule: FraudRule | "";
  shop: string;
  from: string;
  to: string;
};

/**
 * The list's URL parameters, as untrusted text: each parses to a known value or is dropped (the default view, never
 * an error). The service checks every value again.
 */
export function parseFraudQuery(query: Record<string, Param>): {
  form: FraudForm;
  before: string | undefined;
} {
  const status = first(query["status"]);
  const severity = first(query["severity"]);
  const rule = first(query["rule"]);
  const shop = first(query["shop"]).toLowerCase();
  const from = first(query["from"]);
  const to = first(query["to"]);
  const before = first(query["before"]);
  return {
    form: {
      status: (FLAG_STATUS_TABS as readonly string[]).includes(status)
        ? (status as FlagStatusKey)
        : "open",
      severity: (FLAG_SEVERITIES as readonly string[]).includes(severity)
        ? (severity as FlagSeverityKey)
        : "",
      rule: isRule(rule) ? rule : "",
      shop: UUID.test(shop) ? shop : "",
      from: realDay(from) ? from : "",
      to: realDay(to) ? to : "",
    },
    before: CURSOR.test(before) ? before : undefined,
  };
}

/** The list's URL for these filters (the default status and empty ones left out) and an optional cursor. */
export function fraudHref(form: FraudForm, before?: string): string {
  const params = new URLSearchParams();
  if (form.status !== "open") params.set("status", form.status);
  if (form.severity) params.set("severity", form.severity);
  if (form.rule) params.set("rule", form.rule);
  if (form.shop) params.set("shop", form.shop);
  if (form.from) params.set("from", form.from);
  if (form.to) params.set("to", form.to);
  if (before) params.set("before", before);
  const q = params.toString();
  return q ? `/admin/fraud?${q}` : "/admin/fraud";
}

/** True when any filter beyond the status tab is set (the empty state then offers "Clear filters"). */
export const filtered = (form: FraudForm): boolean =>
  Boolean(form.severity || form.rule || form.shop || form.from || form.to);

/** The empty state of a tab (plan §6: "No open flags"). */
export const EMPTY_TEXT: Record<FlagStatusKey, { title: string; message: string }> = {
  open: { title: "No open flags", message: "New flags from the fraud rules show here." },
  dismissed: { title: "No dismissed flags", message: "Flags you dismiss with a note show here." },
  confirmed: {
    title: "No confirmed flags",
    message: "Flags confirmed or acted on show here, with what was done.",
  },
};
