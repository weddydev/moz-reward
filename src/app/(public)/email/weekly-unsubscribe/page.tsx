import { LinkMissing } from "@/features/account/link-pages";
import { AuthCard } from "@/features/auth/AuthCard";
import { WeeklyUnsubscribeForm } from "@/features/email-unsubscribe/WeeklyUnsubscribeForm";
import { WEEKLY_UNSUBSCRIBE_COPY as COPY } from "@/lib/weekly-unsubscribe";
import { weeklyUnsubscribePreview } from "@/server/services/weekly-unsubscribe";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: COPY.title,
  robots: { index: false, follow: false },
  // The token is in the query string: no Referer may carry it anywhere. The button is a Server Action (a fetch, which
  // keeps the real Origin under no-referrer; KI-310), never a native form POST.
  referrer: "no-referrer",
};

/**
 * Where the weekly owner email's "Stop it here" link lands (plan `docs/plans/weekly-unsubscribe.md` §6). Outside the
 * portal groups (no sign-in). The token is verified on the server; a good one shows the shop's name only (never the
 * owner's name or address) and a button. A bad, expired, ex-owner or blocked token shows one generic message. GET
 * changes nothing.
 */
export default async function WeeklyUnsubscribePage({
  searchParams,
}: PageProps<"/email/weekly-unsubscribe">): Promise<React.JSX.Element> {
  const { token } = await searchParams;
  const preview = typeof token === "string" ? await weeklyUnsubscribePreview(token) : null;
  if (!preview || typeof token !== "string") {
    return (
      <AuthCard title={COPY.title}>
        <LinkMissing body={COPY.invalid} />
      </AuthCard>
    );
  }
  return (
    <AuthCard title={COPY.title}>
      <WeeklyUnsubscribeForm
        token={token}
        intro={COPY.intro(preview.shopName)}
        alreadyStopped={preview.stopped ? COPY.alreadyStopped(preview.shopName) : null}
      />
    </AuthCard>
  );
}
