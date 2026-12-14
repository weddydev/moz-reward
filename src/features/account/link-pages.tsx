import Link from "next/link";
import { AuthCard, primaryButtonClass, secondaryButtonClass } from "@/features/auth/AuthCard";

/**
 * The public pages behind P2-13's emailed links (plan §4, §5, §8): `/account/recovery/confirm`,
 * `/account/recovery/cancel` and `/my-data/download`. A GET shows the same neutral page whatever the link holds
 * (it reveals neither whether a request exists nor whose it is); only the POST's answer, a short word in the query
 * (`?result=` or `?data=`), picks a result card. That word comes from the URL, so anyone can type it: each card
 * says only what the person already knows from having pressed the button.
 */

export type LinkPageCopy = {
  title: string;
  body: string;
  /** P5-01: a next step above "Back to home" (an internal path only). */
  action?: { label: string; href: `/${string}` };
};

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;

/** The query word if it is one this page answers with, else null (an unknown word shows the neutral page). */
export function pickResult<K extends string>(
  value: string | string[] | undefined,
  copy: Readonly<Record<K, LinkPageCopy>>,
): K | null {
  const v = one(value);
  return v !== undefined && Object.hasOwn(copy, v) ? (v as K) : null;
}

/** A result card: the title, what happened, and the way home. */
export function LinkResult({
  copy,
  result,
}: {
  copy: LinkPageCopy;
  result: string;
}): React.JSX.Element {
  return (
    <AuthCard title={copy.title}>
      <p className="text-body" role="status" data-testid="link-result" data-result={result}>
        {copy.body}
      </p>
      {copy.action ? (
        <Link
          href={copy.action.href}
          className={primaryButtonClass}
          data-testid="link-result-action"
        >
          {copy.action.label}
        </Link>
      ) : null}
      <Link href="/" className={secondaryButtonClass}>
        Back to home
      </Link>
    </AuthCard>
  );
}

/** What every page shows when its link is unusable (no fragment, a malformed one, or a reload after reading it). */
export function LinkMissing({ body }: { body: string }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-4" data-testid="link-missing">
      <p className="text-body">{body}</p>
      <Link href="/" className={secondaryButtonClass}>
        Back to home
      </Link>
    </div>
  );
}
