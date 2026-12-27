import "server-only";
import { env } from "@/server/env";
import { redactText } from "@/server/jobs/redact";
import { log, serializeError } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { countAuthRefusal, type RefusalReason } from "./refusals";

/**
 * Better Auth's logger through pino (P0-13, C-03). Its own console logger would print outside our redaction and
 * JSON format. Arguments are reduced to safe shapes: errors serialised (pino's serializer), strings scrubbed
 * (emails, phone numbers, URL tokens), anything else by type only (objects can hold user rows). `error` logs are
 * unexpected by definition and also go to Sentry + the developers' alert, except the refusals below.
 */
type Level = "debug" | "info" | "warn" | "error";

const LEVEL_FROM_ENV: Record<string, Level> = {
  trace: "debug",
  debug: "debug",
  info: "info",
  warn: "warn",
  error: "error",
};

function safeArg(arg: unknown): unknown {
  if (arg instanceof Error) return serializeError(arg);
  if (typeof arg === "string") return redactText(arg);
  if (typeof arg === "number" || typeof arg === "boolean" || arg === null) return arg;
  return `[${typeof arg}]`;
}

/*
 * Better Auth logs some requests it refuses as errors: a foreign origin or callback address, a cross-site form, a
 * Google callback with no state or a made-up one. Anyone can send those, so as errors they could use up Sentry's free
 * quota and bury real faults (P5-14, MOZREWARDS-T). They are warnings here, counted in refusals.ts; the refusal itself is unchanged.
 */
const REFUSAL =
  /^(?:Invalid (?:origin|callbackURL|redirectURL|errorCallbackURL|newUserCallbackURL): |Blocked cross-site navigation login attempt|State not found$|INVALID_CALLBACK_REQUEST$)/;
/** What a visitor's own request can make of the state; any other cause (the database, our own code) stays an error. */
const BAD_STATE = new Set([
  "state_not_found",
  "state_mismatch",
  "state_security_mismatch",
  "state_invalid",
]);

function isRefusal(message: string, args: readonly unknown[]): boolean {
  if (REFUSAL.test(message)) return true;
  if (message !== "Failed to parse state") return false;
  const code = (args[0] as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && BAD_STATE.has(code);
}

function refusalReason(message: string): RefusalReason {
  if (message.startsWith("Invalid origin")) return "origin";
  if (message.startsWith("Invalid ")) return "callback";
  return message.startsWith("Blocked cross-site") ? "cross_site" : "state";
}

export function logBetterAuth(reported: Level, message: string, ...args: unknown[]): void {
  const refused = reported === "error" && isRefusal(message, args);
  const level = refused ? "warn" : reported;
  if (refused) countAuthRefusal(refusalReason(message));
  const fields = { src: "better-auth", ...(args.length > 0 ? { args: args.map(safeArg) } : {}) };
  log()[level](fields, redactText(message));
  if (level === "error") {
    const err = args.find((a): a is Error => a instanceof Error) ?? new Error(redactText(message));
    reportUnexpected(err, { where: "better-auth" });
  }
}

export function betterAuthLogger(): {
  disabled: boolean;
  disableColors: boolean;
  level: Level;
  log: (level: Level, message: string, ...args: unknown[]) => void;
} {
  return {
    disabled: false,
    disableColors: true,
    level: LEVEL_FROM_ENV[env().LOG_LEVEL] ?? "info",
    log: logBetterAuth,
  };
}
