import "server-only";
import { render } from "@react-email/render";
import { env } from "@/server/env";
import { ONE_CLICK_POST } from "@/server/integrations/email/headers";
import { EmailLayout } from "./layout";
import { EMAIL_TEMPLATES, type EmailProps, type EmailTemplateId } from "./registry";

export type RenderedEmail = {
  subject: string;
  html: string;
  text: string;
  /** RFC 8058 one-click unsubscribe headers, for a template that defines `listUnsubscribe`. Never logged. */
  headers?: Record<string, string>;
};

/** A link in a rendered email that isn't on this environment's APP_URL (a bug, never sent). */
export class EmailLinkError extends Error {
  constructor(readonly template: string) {
    super(`email "${template}" links outside APP_URL`);
    this.name = "EmailLinkError";
  }
}

/** Every href in the HTML (`&amp;` decoded): the link check and the tests read the same list. */
export function emailLinks(html: string): string[] {
  return [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => (m[1] ?? "").replaceAll("&amp;", "&"));
}

const onApp = (href: string, appUrl: string): boolean => {
  const base = appUrl.replace(/\/+$/, "");
  return href === base || href.startsWith(`${base}/`) || href.startsWith(`${base}?`);
};

/**
 * Renders one registry template: props parsed by its strict schema (unknown fields refused), HTML through the
 * shared layout, the plain-text part from the same tree (or the template's own exact text), and every link
 * checked against the environment's APP_URL. Never log the result: some mails carry sign-in or invite tokens.
 */
export async function renderEmail<T extends EmailTemplateId>(
  id: T,
  props: EmailProps<T>,
  opts: { appUrl?: string } = {},
): Promise<RenderedEmail> {
  const appUrl = (opts.appUrl ?? env().APP_URL).replace(/\/+$/, "");
  // One generic path for every template: the registry entry and its schema belong together by construction.
  const def = EMAIL_TEMPLATES[id] as unknown as (typeof EMAIL_TEMPLATES)["deletion-confirmed"];
  const p = def.props.parse(props) as never;
  const ctx = { ...(p as object), appUrl } as never;
  const tree = (
    <EmailLayout
      preview={def.preview(p)}
      heading={def.heading(p)}
      appUrl={appUrl}
      reason={def.reason}
    >
      {def.Content(ctx)}
    </EmailLayout>
  );
  const html = await render(tree);
  if (emailLinks(html).some((href) => !onApp(href, appUrl))) throw new EmailLinkError(id);
  const custom = (def as { text?: (c: never) => string }).text;
  const text = custom
    ? custom(ctx)
    : await render(tree, {
        plainText: true,
        htmlToTextOptions: { selectors: [{ selector: "h1", options: { uppercase: false } }] },
      });
  const unsubscribe = (def as { listUnsubscribe?: (c: never) => string }).listUnsubscribe?.(ctx);
  if (unsubscribe !== undefined && !onApp(unsubscribe, appUrl)) throw new EmailLinkError(id);
  const headers = unsubscribe
    ? { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": ONE_CLICK_POST }
    : undefined;
  return { subject: def.subject(p), html, text, ...(headers ? { headers } : {}) };
}
