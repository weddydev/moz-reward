/** A policy link from inside a form or sheet: a new tab, so the form or the open sheet keeps what was typed. */
export function PolicyLinkNewTab({
  href,
  children,
  testId,
}: {
  href: string;
  children: string;
  testId?: string;
}): React.JSX.Element {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="hit-44 font-semibold underline underline-offset-2"
      data-testid={testId}
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
