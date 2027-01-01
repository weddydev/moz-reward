import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { z } from "zod";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { countEmailSent } from "@/server/ops/usage";
import { checkEmailHeaders, type EmailHeaders } from "./headers";

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Short label for logs, e.g. "magic-link". Never log the body: it can contain sign-in tokens. */
  kind: string;
  /**
   * Extra headers: only RFC 8058 one-click unsubscribe (headers.ts allowlist; the weekly owner email). Checked again
   * by every provider before sending. Never logged: the URL carries a token.
   */
  headers?: EmailHeaders;
  /** The mail's link must not pass through a provider's click tracking: never sent by one in `TRACKS_LINKS`. */
  noTrackedLinks?: true;
  /** Resend's share of the day is (nearly) used: the other provider first, Resend as its failover (emails/budget.ts). */
  resendLast?: true;
};

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export type EmailProviderName = "smtp" | "resend" | "brevo" | "mailjet";

/**
 * Providers that rewrite links to count clicks (H-116, T-35): the link, and the token in it, would pass through their
 * server. Brevo has no off switch; Mailjet has one per message, not proven yet (H-153). Take one off this list only
 * once a test mail through it shows our own address in its link.
 */
const TRACKS_LINKS: ReadonlySet<EmailProviderName> = new Set(["brevo", "mailjet"]);

const TIMEOUT_MS = 10_000;

function parseFrom(from: string): { name?: string; email: string } {
  const m = /^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/.exec(from);
  const address = m?.[2]?.trim();
  if (!address) return { email: from.trim() };
  const name = m?.[1]?.trim();
  return name ? { name, email: address } : { email: address };
}

/** A provider error that is safe to log: a status or code, never the recipient or the body. */
export class EmailProviderError extends Error {
  constructor(
    readonly provider: EmailProviderName,
    readonly reason: string,
  ) {
    super(`${provider}: ${reason}`);
    this.name = "EmailProviderError";
  }
}

/** The message's extra headers as sent, or throws EmailHeaderError (on APP_URL; plain http only in local/test). */
function sendableHeaders(message: EmailMessage): Record<string, string> | undefined {
  const e = env();
  return checkEmailHeaders(message.headers, {
    allowHttp: e.APP_ENV === "local" || e.APP_ENV === "test",
    appUrl: e.APP_URL,
  });
}

/**
 * nodemailer resolves a host name with DNS queries (A and AAAA), not the hosts file. When only the AAAA query for
 * `localhost` is answered it dials ::1 alone, and Mailpit is published on 127.0.0.1 only: ECONNREFUSED, reported
 * as ESOCKET (KI-387). An address needs no lookup.
 */
const smtpHost = (host: string | undefined): string | undefined =>
  host === "localhost" ? "127.0.0.1" : host;

let smtpTransport: Transporter | undefined;

/** SMTP (Mailpit in local/test; any SMTP relay elsewhere). */
const smtpProvider: EmailProvider = {
  async send(message) {
    const e = env();
    const headers = sendableHeaders(message);
    smtpTransport ??= nodemailer.createTransport({
      host: smtpHost(e.SMTP_HOST),
      port: e.SMTP_PORT ?? 1025,
      secure: false,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
    });
    try {
      await smtpTransport.sendMail({
        from: e.EMAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(headers ? { headers } : {}),
      });
    } catch (err) {
      // nodemailer messages can quote the recipient: keep only its code.
      const info = (err ?? {}) as { code?: string; responseCode?: number };
      throw new EmailProviderError(
        "smtp",
        info.responseCode ? String(info.responseCode) : (info.code ?? "send failed"),
      );
    }
  },
};

/** The connection never opened, so the provider can't have taken the mail. */
const NEVER_OPENED: ReadonlySet<string> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** The provider surely did not take the mail, and may later (P5-14): down, over its limit, or never reached. */
export const refusedOutright = (err: unknown): boolean =>
  err instanceof EmailProviderError && /^(http-(429|5\d\d)|refused)$/.test(err.reason);

async function postJson(
  provider: EmailProviderName,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const { code } = ((err as Error).cause ?? {}) as { code?: string };
    const unopened = code !== undefined && NEVER_OPENED.has(code);
    throw new EmailProviderError(
      provider,
      (err as Error).name === "TimeoutError" ? "timeout" : unopened ? "refused" : "network",
    );
  }
  if (!res.ok) throw new EmailProviderError(provider, `http-${String(res.status)}`);
  return res;
}

const resendProvider = (apiKey: string): EmailProvider => ({
  async send(message) {
    const headers = sendableHeaders(message);
    await postJson(
      "resend",
      "https://api.resend.com/emails",
      { authorization: `Bearer ${apiKey}` },
      {
        from: env().EMAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(headers ? { headers } : {}),
      },
    );
  },
});

const brevoProvider = (apiKey: string): EmailProvider => ({
  async send(message) {
    const headers = sendableHeaders(message);
    await postJson(
      "brevo",
      "https://api.brevo.com/v3/smtp/email",
      { "api-key": apiKey },
      {
        sender: parseFrom(env().EMAIL_FROM),
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        ...(message.html ? { htmlContent: message.html } : {}),
        ...(headers ? { headers } : {}),
      },
    );
  },
});

/** What Mailjet answers per message; its docs don't say that a 200 means every message was accepted. */
const mailjetAnswer = z.object({ Messages: z.tuple([z.object({ Status: z.literal("success") })]) });

/** `apiKey` is Mailjet's pair, `key:secret`: exactly what HTTP Basic takes (env.ts checks the shape). */
const mailjetProvider = (apiKey: string): EmailProvider => ({
  async send(message) {
    const headers = sendableHeaders(message);
    const from = parseFrom(env().EMAIL_FROM);
    const res = await postJson(
      "mailjet",
      "https://api.mailjet.com/v3.1/send",
      { authorization: `Basic ${Buffer.from(apiKey).toString("base64")}` },
      {
        Messages: [
          {
            From: { Email: from.email, ...(from.name ? { Name: from.name } : {}) },
            To: [{ Email: message.to }],
            Subject: message.subject,
            TextPart: message.text,
            ...(message.html ? { HTMLPart: message.html } : {}),
            ...(headers ? { Headers: headers } : {}),
            TrackClicks: "disabled",
            TrackOpens: "disabled",
          },
        ],
      },
    );
    const answer: unknown = await res.json().catch(() => {
      throw new EmailProviderError("mailjet", "unreadable answer");
    });
    // Its error text can quote the recipient: only the fact is kept.
    if (!mailjetAnswer.safeParse(answer).success)
      throw new EmailProviderError("mailjet", "not accepted");
  },
});

/** A provider by name with its key (the sender wires primary + fallback; tests build their own). */
export function emailProvider(name: EmailProviderName, apiKey?: string): EmailProvider {
  switch (name) {
    case "smtp":
      return smtpProvider;
    case "resend":
      return resendProvider(apiKey ?? "");
    case "brevo":
      return brevoProvider(apiKey ?? "");
    case "mailjet":
      return mailjetProvider(apiKey ?? "");
    default: {
      const unreachable: never = name;
      throw new Error(`Unknown email provider: ${String(unreachable)}`);
    }
  }
}

type Named = { name: EmailProviderName; provider: EmailProvider };
/** `unsent`: an address nothing can reach; no provider was handed the mail. */
export type EmailSent = { via: EmailProviderName; unsent?: true };
export type EmailSender = (message: EmailMessage) => Promise<EmailSent>;

const isUnmailable = (to: string): boolean => /\.invalid\.?>?\s*$/i.test(to);

const reasonOf = (err: unknown): string =>
  err instanceof EmailProviderError ? err.reason : err instanceof Error ? err.name : "error";

/**
 * Primary, then the secondary when the primary fails for any reason (error status incl. its quota's 429,
 * timeout, network): ARCHITECTURE §2/§10, P0-19. Both failing throws an EmailProviderError naming each
 * provider's reason only. Logs carry the kind and reasons, never the address or body. The daily budget and
 * drop order are applied before this, by src/server/emails/send.ts (P2-11).
 * A `noTrackedLinks` mail skips every provider that tracks links, so it has no failover today: the error is thrown.
 */
export function createEmailSender(first: Named, second?: Named): EmailSender {
  return async (message) => {
    // W7 (A8): `.invalid` can never receive mail (RFC 2606); handing one to a real provider only earns a bounce. Decided
    // by the provider, not a setting: a deployed server can't run on smtp (env.ts), and local and test mail stays in
    // Mailpit, where the tests' own addresses live. Not an error, so no job retries it.
    if (first.name !== "smtp" && isUnmailable(message.to)) {
      log().warn({ kind: message.kind }, "email to an .invalid address not sent");
      return { via: first.name, unsent: true };
    }
    const usable = [first, second].filter(
      (p): p is Named => p !== undefined && !(message.noTrackedLinks && TRACKS_LINKS.has(p.name)),
    );
    if (message.resendLast && usable[0]?.name === "resend") usable.reverse();
    const [primary, fallback] = usable;
    if (!primary) throw new EmailProviderError(first.name, "tracks links; mail not sent");
    try {
      await primary.provider.send(message);
      return { via: primary.name };
    } catch (err) {
      if (!fallback) throw err;
      log().warn(
        {
          kind: message.kind,
          provider: primary.name,
          reason: reasonOf(err),
          fallback: fallback.name,
        },
        "email provider failed; sending through the fallback",
      );
      try {
        await fallback.provider.send(message);
        return { via: fallback.name };
      } catch (secondErr) {
        log().error(
          { kind: message.kind, provider: fallback.name, reason: reasonOf(secondErr) },
          "email fallback provider failed too",
        );
        throw new EmailProviderError(
          fallback.name,
          `${primary.name} ${reasonOf(err)}; ${fallback.name} ${reasonOf(secondErr)}`,
        );
      }
    }
  };
}

let shared: EmailSender | undefined;

function sender(): EmailSender {
  if (shared) return shared;
  const e = env();
  const fallback = e.EMAIL_FALLBACK_PROVIDER;
  shared = createEmailSender(
    { name: e.EMAIL_PROVIDER, provider: emailProvider(e.EMAIL_PROVIDER, e.EMAIL_API_KEY) },
    fallback
      ? { name: fallback, provider: emailProvider(fallback, e.EMAIL_FALLBACK_API_KEY) }
      : undefined,
  );
  return shared;
}

/**
 * Hands one message to the providers (primary, then fallback) and counts it. Only the email sender
 * (src/server/emails/send.ts) and `pnpm test:live` call this (eslint): every app email is a registry template.
 */
export async function sendEmail(message: EmailMessage): Promise<EmailSent> {
  const sent = await sender()(message);
  // P0-13: today's sends vs the providers' combined cap (70% alert, System page; P2-11 budget).
  if (!sent.unsent) countEmailSent(sent.via);
  return sent;
}

/** One named provider with the configured key, for `pnpm test:live` (each provider proved on its own). */
export function configuredProvider(which: "primary" | "fallback"): Named | null {
  const e = env();
  if (which === "primary") {
    return { name: e.EMAIL_PROVIDER, provider: emailProvider(e.EMAIL_PROVIDER, e.EMAIL_API_KEY) };
  }
  const name = e.EMAIL_FALLBACK_PROVIDER;
  return name ? { name, provider: emailProvider(name, e.EMAIL_FALLBACK_API_KEY) } : null;
}
