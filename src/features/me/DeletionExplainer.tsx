/**
 * What deleting a Moz Rewards account does (P5-01; PRODUCT §17, COMPLIANCE §2; the privacy policy's "Delete your
 * account" wording, said the same way). Shown on `/delete-account` (signed out, linked from Google Play) and on the
 * confirm page.
 */
export const DELETED_ITEMS: readonly string[] = [
  "Your name, email address, phone number and birthday, and your sign-in",
  "Your Market listings, and the words in feedback you sent",
  "Your notifications, saved offers and private offers",
];

export const KEPT_ITEMS: readonly string[] = [
  "The record of gold added or taken away, with a membership number only (no name or contact details), so each shop's books still add up",
  "The score and date of each feedback you sent, without your words",
  "Security records (who did what, and when), kept for their set time",
  "A record that you made a complaint about your data, what it was about and its dates, without your words, for 3 years after it is closed",
];

export function DeletionExplainer({
  headingLevel = 2,
}: {
  headingLevel?: 2 | 3;
}): React.JSX.Element {
  const H = headingLevel === 2 ? "h2" : "h3";
  const headingClass = headingLevel === 2 ? "text-h2" : "text-h3";
  return (
    <div className="flex flex-col gap-5" data-testid="deletion-explainer">
      <section className="flex flex-col gap-2">
        <H className={headingClass}>What is deleted</H>
        <ul className="text-body flex list-disc flex-col gap-1.5 pl-5">
          {DELETED_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <H className={headingClass}>What we keep</H>
        <ul className="text-body flex list-disc flex-col gap-1.5 pl-5">
          {KEPT_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
      <p className="text-body font-semibold">
        Your gold and any unredeemed rewards, at every shop, are lost: they can&apos;t be used
        again.
      </p>
      <p className="text-body">
        You&apos;re signed out on every device straight away, live reward and offer codes stop
        working, and the deletion is finished within one month. It can&apos;t be undone.
      </p>
    </div>
  );
}
