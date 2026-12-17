import { ChevronLeft, FileWarning } from "lucide-react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import type { LegalBlock, LegalPage } from "@/content/legal/types";
import { LEGAL_DEMO_NOTE, LEGAL_DRAFT_MARKER } from "@/content/legal/types";
import { CookieSettingsButton } from "@/features/consent/CookieSettingsButton";
import { clientEnv } from "@/lib/env";
import {
  legalHref,
  MARKETPLACE_LEGAL_LINKS,
  MARKETPLACE_LEGAL_SLUGS,
  SITE_LEGAL_LINKS,
} from "@/lib/legal-paths";

/** The cookie notice is on (root layout): only then is there an analytics choice to change. */
const analyticsConfigured = (): boolean =>
  Boolean(clientEnv.NEXT_PUBLIC_UMAMI_PATH && clientEnv.NEXT_PUBLIC_UMAMI_WEBSITE_ID);

const COOKIE_NOTICE_SLUG = "cookie-notice";

const isMarketplacePage = (slug: string): boolean =>
  (MARKETPLACE_LEGAL_SLUGS as readonly string[]).includes(slug);

/**
 * The way back and the policy links under a page: the Market's three link to each other and back to the Market
 * (P4-05); the site's seven (P5-05) link to each other and back to the start page.
 */
function pageGroup(slug: string): {
  back: { href: string; label: string };
  nav: string;
  links: readonly { slug: string; label: string; href: string }[];
} {
  if (isMarketplacePage(slug))
    return {
      back: { href: "/market", label: "Market" },
      nav: "Marketplace policies",
      links: [
        ...MARKETPLACE_LEGAL_LINKS.map((l) => ({ ...l, href: legalHref(l.slug) })),
        { slug: "", label: "Back to the Market", href: "/market" },
      ],
    };
  return { back: { href: "/", label: "Moz Rewards" }, nav: "Policies", links: SITE_LEGAL_LINKS };
}

function Block({ block }: { block: LegalBlock }): React.JSX.Element {
  if (block.kind === "p") return <p className="text-body">{block.text}</p>;
  if (block.kind === "list")
    return (
      <ul className="text-body flex list-disc flex-col gap-1.5 pl-5">
        {block.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  return (
    <p className="text-body">
      <Link
        href={legalHref(block.slug)}
        prefetch={false}
        className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
      >
        {block.text}
      </Link>
    </p>
  );
}

/**
 * A policy page at `/legal/<slug>` (COMPLIANCE §8, P4-05), and at `/terms`, `/terms/shop` and `/privacy` for three of
 * the site's pages (P5-05): public, signed in or not, whether or not the marketplace flag is on. A draft carries the "Draft — requires legal review" marker above the title until the solicitor signs
 * it off (H-74). Plain server-rendered text: readable at 320 px without sideways scrolling, no scripts needed. While
 * analytics is set up, Cookie settings (P5-05) ends the Cookie Notice page and the site policy nav, and reopens the
 * cookie notice.
 */
export function LegalPageView({
  page,
  cookieSettings = analyticsConfigured(),
}: {
  page: LegalPage;
  /** Show Cookie settings (end of the Cookie Notice, site policy nav; P5-05). Default: when analytics is set up. */
  cookieSettings?: boolean;
}): React.JSX.Element {
  const group = pageGroup(page.slug);
  const siteGroup = !isMarketplacePage(page.slug);
  return (
    <main
      id="main"
      data-page="legal"
      data-legal={page.slug}
      className="mx-auto flex w-full max-w-[720px] flex-1 flex-col gap-6 px-4 pt-8 pb-[max(32px,env(safe-area-inset-bottom))] [overflow-wrap:anywhere] md:px-8 lg:pt-12"
    >
      {/* A way back at the top too, not only after the last section (P4-A close design LOW). */}
      <Link
        href={group.back.href}
        prefetch={false}
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
        data-testid="legal-back"
      >
        <Icon icon={ChevronLeft} size={18} /> {group.back.label}
      </Link>
      {page.draft ? (
        <p
          role="note"
          className="bg-champagne text-ink text-body flex items-start gap-3 rounded-lg px-4 py-3 font-semibold"
          data-testid="legal-draft"
        >
          <Icon icon={FileWarning} size={24} className="mt-0.5 shrink-0" />
          {LEGAL_DRAFT_MARKER}
        </p>
      ) : null}
      {page.draft ? (
        <p className="text-small text-ink-2" data-testid="legal-demo">
          {LEGAL_DEMO_NOTE}
        </p>
      ) : null}
      <header className="flex flex-col gap-2">
        <h1 className="text-h1">{page.title}</h1>
        <p className="text-body text-ink-2">{page.summary}</p>
        <p className="text-small text-ink-2">Last updated {page.updated}</p>
      </header>
      {page.sections.map((section) => (
        <section key={section.heading} className="flex flex-col gap-3">
          <h2 className="text-h2">{section.heading}</h2>
          {section.blocks.map((block, i) => (
            <Block key={i} block={block} />
          ))}
        </section>
      ))}
      {cookieSettings && page.slug === COOKIE_NOTICE_SLUG ? (
        <CookieSettingsButton appearance="button" />
      ) : null}
      <nav aria-label={group.nav} className="border-line flex flex-col gap-1 border-t pt-4">
        <ul className="text-small flex flex-wrap gap-x-5 gap-y-0">
          {group.links.map((link) => (
            <li key={link.href}>
              <Link
                href={link.href}
                prefetch={false}
                aria-current={link.slug === page.slug ? "page" : undefined}
                className="hit-44 inline-flex min-h-11 items-center underline underline-offset-2 aria-[current=page]:font-semibold aria-[current=page]:no-underline"
              >
                {link.label}
              </Link>
            </li>
          ))}
          {cookieSettings && siteGroup ? (
            <li>
              <CookieSettingsButton appearance="link" />
            </li>
          ) : null}
        </ul>
      </nav>
    </main>
  );
}
