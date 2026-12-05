import { Fragment } from "react";

/**
 * Long addresses and links wrap at their natural joints instead of mid-word (P2-16, DESIGN §5): a `<wbr>` before
 * "@" and "?" and after ".", "/" and "-", so "anna.lee@example.co.uk" breaks as "anna.lee" / "@example.co.uk" and a
 * tag link after a slash, never inside the shop code. `[overflow-wrap:anywhere]` stays the last resort for a part
 * still too wide for its line.
 */
export function SoftBreaks({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(?=[@?])|(?<=[./-])/);
  return (
    <span className="[overflow-wrap:anywhere]">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 ? <wbr /> : null}
          {p}
        </Fragment>
      ))}
    </span>
  );
}
