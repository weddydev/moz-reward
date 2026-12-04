import { FragmentLinkForm } from "@/features/account/FragmentLinkForm";
import { RECOVERY_CONFIRM_COPY as COPY } from "@/features/account/link-copy";
import { LinkMissing, LinkResult, pickResult } from "@/features/account/link-pages";
import { AuthCard } from "@/features/auth/AuthCard";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Confirm your new email address",
  robots: { index: false, follow: false },
  // The token rides in the fragment, which no Referer carries; nothing leaves for another site either (plan §4 [16]). Not
  // "no-referrer": under it a form POST sends `Origin: null`, which the route's same-origin check refuses (KI-310).
  referrer: "same-origin",
};

/**
 * Where the account recovery's confirm link lands, sent to the NEW address (P2-13 plan §4 [3]). The page reads
 * `#<recoveryId>.<token>`, drops it from the address bar, and POSTs it to `/api/account/recovery/confirm` only when
 * the button is pressed; the route answers with `?result=`. GET reveals nothing about the request.
 */
export default async function ConfirmRecoveryPage({
  searchParams,
}: PageProps<"/account/recovery/confirm">): Promise<React.JSX.Element> {
  const result = pickResult((await searchParams).result, COPY.results);
  if (result) return <LinkResult copy={COPY.results[result]} result={result} />;
  return (
    <AuthCard title={COPY.intro.title} subtitle={COPY.intro.body}>
      <FragmentLinkForm
        action="/api/account/recovery/confirm"
        idField="recoveryId"
        submitLabel={COPY.submit}
        pendingLabel={COPY.pending}
        missing={<LinkMissing body={COPY.missing} />}
      />
    </AuthCard>
  );
}
