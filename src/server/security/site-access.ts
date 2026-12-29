import "server-only";
import { z } from "zod";
import { log } from "@/server/log";

/**
 * The lock on production while it is private (W3, docs/plans/private-production.md). One setting, `SITE_ACCESS`, and
 * one list, `ACCESS_ALLOWLIST`: only a listed address gets a new account or (without an account) a sign-in link.
 * Absent or unknown setting: production is private, every other environment is open. A list that is missing, blank or
 * has a bad entry counts as empty, so nobody new gets in and existing accounts still sign in; the boot never fails.
 * Read at call time, not from the cached env, so tests switch it with `vi.stubEnv` (as `demoMode` does).
 * Nothing here logs an address: a refusal is a reason and a running count.
 */
type Source = Readonly<Record<string, string | undefined>>;

export function siteIsPrivate(source: Source = process.env): boolean {
  if (source.SITE_ACCESS === "private") return true;
  if (source.SITE_ACCESS === "open") return false;
  return source.APP_ENV === "production";
}

/** The one form an address is compared in. Plus and dot forms stay different addresses. */
const normalise = (email: string): string => email.trim().toLowerCase();

const NOBODY: ReadonlySet<string> = new Set();
/** The last list read, so a request doesn't parse it again and a bad one is reported once. */
let last: { raw: string | undefined; list: ReadonlySet<string> } | undefined;

function allowlist(raw: string | undefined): ReadonlySet<string> {
  if (last && last.raw === raw) return last.list;
  const entries = (raw ?? "").split(",").map(normalise).filter(Boolean);
  const bad = entries.filter((e) => !z.email().safeParse(e).success).length;
  const usable = entries.length > 0 && bad === 0;
  if (!usable) {
    log().error(
      { entries: entries.length, bad },
      "ACCESS_ALLOWLIST is blank or has a bad entry: nobody new can sign in while the site is private",
    );
  }
  last = { raw, list: usable ? new Set(entries) : NOBODY };
  return last.list;
}

/** May this address open an account now? Always while the site is open. */
export function addressAllowed(email: string, source: Source = process.env): boolean {
  return !siteIsPrivate(source) || allowlist(source.ACCESS_ALLOWLIST).has(normalise(email));
}

const refused = { account: 0, link: 0 };

/** One log line per refusal since this process started: what was refused and how many so far. */
export function noteSiteAccessRefusal(reason: keyof typeof refused): void {
  refused[reason] += 1;
  log().info({ reason, count: refused[reason] }, "site is private: address not on the allow list");
}
