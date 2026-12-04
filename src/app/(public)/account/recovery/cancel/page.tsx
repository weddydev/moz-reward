import { FragmentLinkForm } from "@/features/account/FragmentLinkForm";
import { RECOVERY_CANCEL_COPY as COPY } from "@/features/account/link-copy";
import { LinkMissing, LinkResult, pickResult } from "@/features/account/link-pages";
import { AuthCard } from "@/features/auth/AuthCard";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Stop the email change",
  robots: { index: false, follow: false },
  // The token rides in the fragment, which no Referer carries; nothing leaves for another site either (plan §4 [16]). Not
  // "no-referrer": under it a form POST sends `Origin: null`, which the route's same-origin check refuses (KI-310).
  referrer: "same-origin",
};

/**
 * Where the account recovery notice's cancel link lands, sent to the OLD address during the 72-hour hold (P2-13
 * plan §4 "Cancel"). The page reads `#<recoveryId>.<token>`, drops it from the address bar, and POSTs it to
 * `/api/account/recovery/cancel` only when the button is pressed (mail scanners GET links); the route answers with
 * `?result=`. GET shows the same neutral page whatever the link names.
 */
export default async function CancelRecoveryPage({
  searchParams,
}: PageProps<"/account/recovery/cancel">): Promise<React.JSX.Element> {
  const result = pickResult((await searchParams).result, COPY.results);
  if (result) return <LinkResult copy={COPY.results[result]} result={result} />;
  return (
    <AuthCard title={COPY.intro.title} subtitle={COPY.intro.body}>
      <FragmentLinkForm
        action="/api/account/recovery/cancel"
        idField="recoveryId"
        submitLabel={COPY.submit}
        pendingLabel={COPY.pending}
        missing={<LinkMissing body={COPY.missing} />}
      />
    </AuthCard>
  );
}
