import { ChevronDown, ChevronLeft } from "lucide-react";
import Link from "next/link";
import { cardClasses } from "@/components/ui/card-classes";
import { Icon } from "@/components/ui/Icon";
import { HELP_QUESTIONS } from "@/content/help";
import { DELETE_ACCOUNT_PATH } from "@/lib/age";
import { SITE_LEGAL_LINKS } from "@/lib/legal-paths";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Help",
  description: "Answers to common questions about Moz Rewards, and the policy pages.",
};

/**
 * Help (P5-01; PRODUCT §17): the common questions as native disclosures (no script needed, keyboard and screen
 * readers get them for free), then the policy pages and the delete-account page. Public, signed in or not, like the
 * policy pages it lists; Me links here as "Help and policies".
 */
export default function HelpPage(): React.JSX.Element {
  return (
    <main
      id="main"
      data-page="help"
      className="mx-auto flex w-full max-w-[720px] flex-1 flex-col gap-6 px-4 pt-8 pb-[max(32px,env(safe-area-inset-bottom))] [overflow-wrap:anywhere] md:px-8 lg:pt-12"
    >
      <Link
        href="/me"
        prefetch={false}
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 min-w-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Me
      </Link>
      <header className="flex flex-col gap-2">
        <h1 className="text-h1">Help</h1>
        <p className="text-body text-ink-2">Quick answers, and where to find each setting.</p>
      </header>
      <section aria-labelledby="help-questions" className="flex flex-col gap-3">
        <h2 id="help-questions" className="text-h2">
          Common questions
        </h2>
        <div
          className={cardClasses("placed", "divide-line flex flex-col divide-y overflow-hidden")}
        >
          {HELP_QUESTIONS.map((q) => (
            <details key={q.id} className="group" data-testid={`help-${q.id}`}>
              <summary className="text-body flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 font-semibold [&::-webkit-details-marker]:hidden">
                <span className="flex-1">{q.question}</span>
                <Icon
                  icon={ChevronDown}
                  size={18}
                  className="text-ink-2 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <p className="text-body text-ink-2 px-4 pb-4">{q.answer}</p>
            </details>
          ))}
        </div>
      </section>
      <nav aria-labelledby="help-policies" className="flex flex-col gap-3">
        <h2 id="help-policies" className="text-h2">
          Policies
        </h2>
        <ul className="text-body flex flex-col">
          {SITE_LEGAL_LINKS.map((link) => (
            <li key={link.href}>
              <Link
                href={link.href}
                prefetch={false}
                className="inline-flex min-h-11 items-center underline underline-offset-2"
              >
                {link.label}
              </Link>
            </li>
          ))}
          <li>
            <Link
              href={DELETE_ACCOUNT_PATH}
              prefetch={false}
              className="inline-flex min-h-11 items-center underline underline-offset-2"
            >
              Delete your account
            </Link>
          </li>
        </ul>
      </nav>
    </main>
  );
}
