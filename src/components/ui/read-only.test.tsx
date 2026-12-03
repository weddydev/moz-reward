// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const linkProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
    linkProps.push(props);
    return <a href={String(props["href"])}>{props.children}</a>;
  },
}));

const { TransitionLink } = await import("@/components/motion/TransitionLink");
const { NoPrefetchScope } = await import("./read-only");

describe("[P2-12] an admin's view as shop prefetches nothing", () => {
  it("[P2-12] stops links prefetching inside the scope, and only there", () => {
    linkProps.length = 0;
    render(
      <>
        <TransitionLink href="/dashboard">Normal</TransitionLink>
        <NoPrefetchScope>
          <TransitionLink href="/dashboard/customers" prefetch>
            Viewed
          </TransitionLink>
        </NoPrefetchScope>
      </>,
    );
    expect(linkProps).toHaveLength(2);
    expect(linkProps[0]).not.toHaveProperty("prefetch");
    expect(linkProps[1]).toHaveProperty("prefetch", false);
  });
});
