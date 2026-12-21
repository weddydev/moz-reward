import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { DEMO_NOTICE, DEMO_TERMS } from "@/lib/demo-notice";
import { demoModeForRequest } from "@/server/demo-mode";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: DEMO_TERMS.title,
  robots: { index: false, follow: false },
};

/**
 * `/demo-terms` (DI-04): the demo notice again, with who to contact and the date. Exists only while `DEMO_MODE` is on
 * (or this request turns it on through the E2E override); off → a plain 404. Public, plain server-rendered text.
 */
export default async function Page(): Promise<React.JSX.Element> {
  if (!(await demoModeForRequest())) notFound();
  return (
    <main
      id="main"
      data-page="demo-terms"
      className="mx-auto flex w-full max-w-[720px] flex-1 flex-col gap-6 px-4 pt-8 pb-[max(32px,env(safe-area-inset-bottom))] [overflow-wrap:anywhere] md:px-8 lg:pt-12"
    >
      <Link
        href="/"
        prefetch={false}
        className="text-small text-ink-2 hover:text-ink inline-flex min-h-11 items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Moz Rewards
      </Link>
      <header className="flex flex-col gap-2">
        <h1 className="text-h1">{DEMO_TERMS.title}</h1>
        <p className="text-small text-ink-2" data-testid="demo-terms-updated">
          Last updated {DEMO_TERMS.updated}
        </p>
      </header>
      <section className="flex flex-col gap-3" data-testid="demo-terms-notice">
        <h2 className="text-h2">{DEMO_NOTICE.title}</h2>
        {DEMO_NOTICE.paragraphs.map((p) => (
          <p key={p} className="text-body">
            {p}
          </p>
        ))}
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-h2">Contact us</h2>
        <p className="text-body" data-testid="demo-terms-contact">
          To ask a question, or to ask us to delete your information sooner, email{" "}
          <span className="font-semibold">{DEMO_TERMS.contact}</span>.
        </p>
      </section>
    </main>
  );
}
