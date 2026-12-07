import "server-only";

/**
 * Extra mail headers (plan `docs/plans/weekly-unsubscribe.md` §3). Only RFC 8058 one-click unsubscribe exists today,
 * so exactly two names are allowed, compared case-insensitively and sent with their canonical spelling:
 *   - `List-Unsubscribe: <https://APP_URL/…?token=…>`: one https URL in angle brackets, nothing else (no mailto, no
 *     second URL), built only from URL-safe characters, so no value can carry CR/LF or another header;
 *   - `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, exactly.
 * A message with any other header, or a value off this shape, is refused before it reaches a provider.
 */
export type EmailHeaders = Readonly<Record<string, string>>;

export class EmailHeaderError extends Error {
  constructor(readonly reason: string) {
    super(`email header refused: ${reason}`);
    this.name = "EmailHeaderError";
  }
}

const CANONICAL = {
  "list-unsubscribe": "List-Unsubscribe",
  "list-unsubscribe-post": "List-Unsubscribe-Post",
} as const;
type Lower = keyof typeof CANONICAL;

const isAllowed = (name: string): name is Lower => Object.hasOwn(CANONICAL, name);

/** An https (or, local/test only, http) URL of URL-safe characters with a `token` query value. */
const unsubscribeValue = (allowHttp: boolean): RegExp =>
  new RegExp(
    `^<${allowHttp ? "https?" : "https"}://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:/[A-Za-z0-9._~-]+)+\\?token=[A-Za-z0-9._-]{1,200}>$`,
  );

export const ONE_CLICK_POST = "List-Unsubscribe=One-Click";

/**
 * The headers as sent (canonical names), or throws EmailHeaderError. `allowHttp` only where APP_URL is plain http
 * (local and test); staging and production APP_URLs are https. `appUrl`: this environment's APP_URL, which the
 * List-Unsubscribe URL must start with.
 */
export function checkEmailHeaders(
  headers: EmailHeaders | undefined,
  opts: { allowHttp: boolean; appUrl: string },
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (!isAllowed(name)) throw new EmailHeaderError("unknown header name");
    const canonical = CANONICAL[name];
    if (canonical in out) throw new EmailHeaderError("duplicate header");
    if (/[\r\n\0]/.test(value)) throw new EmailHeaderError("line break in a value");
    if (name === "list-unsubscribe" && !unsubscribeValue(opts.allowHttp).test(value)) {
      throw new EmailHeaderError("List-Unsubscribe is not one URL of the allowed shape");
    }
    // Defence in depth (security review LOW 5): render.tsx ties the URL to APP_URL; the provider layer checks it too.
    if (name === "list-unsubscribe" && !value.startsWith(`<${opts.appUrl.replace(/\/+$/, "")}/`)) {
      throw new EmailHeaderError("List-Unsubscribe is not on APP_URL");
    }
    if (name === "list-unsubscribe-post" && value !== ONE_CLICK_POST) {
      throw new EmailHeaderError("List-Unsubscribe-Post must be List-Unsubscribe=One-Click");
    }
    out[canonical] = value;
  }
  // RFC 8058 §3: the Post header is meaningless (and refused here) without the URL it applies to.
  if ("List-Unsubscribe-Post" in out && !("List-Unsubscribe" in out)) {
    throw new EmailHeaderError("List-Unsubscribe-Post without List-Unsubscribe");
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
