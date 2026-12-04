import { FragmentLinkForm } from "@/features/account/FragmentLinkForm";
import { DSAR_DOWNLOAD_COPY as COPY } from "@/features/account/link-copy";
import { LinkMissing, LinkResult, pickResult } from "@/features/account/link-pages";
import { AuthCard } from "@/features/auth/AuthCard";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Download your data",
  robots: { index: false, follow: false },
  // The token rides in the fragment, which no Referer carries; nothing leaves for another site either (plan §5 [10]). Not
  // "no-referrer": under it a form POST sends `Origin: null`, which the route's same-origin check refuses (KI-310).
  referrer: "same-origin",
};

/**
 * Where the "your data is ready" email's link lands (P2-13 plan §5 [10], PRODUCT §17). No sign-in needed (a
 * blocked customer keeps the right of access): the page reads `#<requestId>.<token>`, drops it from the address
 * bar, and POSTs it to `/api/data-export` when the button is pressed. The answer is the zip itself (the page stays,
 * and a later press downloads again, up to the link's 5), or a 303 back here with `?data=<reason>`.
 */
export default async function DataDownloadPage({
  searchParams,
}: PageProps<"/my-data/download">): Promise<React.JSX.Element> {
  const reason = pickResult((await searchParams).data, COPY.results);
  if (reason) return <LinkResult copy={COPY.results[reason]} result={reason} />;
  return (
    <AuthCard title={COPY.intro.title} subtitle={COPY.intro.body}>
      <FragmentLinkForm
        action="/api/data-export"
        idField="requestId"
        submitLabel={COPY.submit}
        pendingLabel={COPY.pending}
        pendingHint={COPY.hint}
        repeatable
        missing={<LinkMissing body={COPY.missing} />}
      />
    </AuthCard>
  );
}
