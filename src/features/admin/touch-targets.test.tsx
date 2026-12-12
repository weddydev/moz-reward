// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OverviewBoard } from "./overview/OverviewBoard";
import { FailedJobsTable } from "./system/FailedJobsTable";
import type { OverviewView } from "./overview/view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/admin/system",
}));
vi.mock("./system/actions", () => ({
  failedJobAction: vi.fn(),
  previewDiscardLikeAction: vi.fn(),
  stepUpForDiscardLikeAction: vi.fn(),
  discardLikeAction: vi.fn(),
}));

const VIEW: OverviewView = {
  kpis: [],
  alerts: [
    {
      key: "recoveries",
      text: "2 recovery requests waiting",
      href: "/admin/customers",
      tone: "warning",
    },
  ],
  applications: [],
  activity: { points: [], total: "0", empty: true },
  regions: { rows: [], max: 0, empty: true },
  fraud: {
    total: "3",
    href: "/admin/fraud",
    rows: [
      { key: "high", label: "High", value: "1", href: "/admin/fraud?severity=high" },
      { key: "medium", label: "Medium", value: "1", href: "/admin/fraud?severity=medium" },
      { key: "low", label: "Low", value: "1", href: "/admin/fraud?severity=low" },
    ],
  },
};

/** The server-rendered link whose text includes `text`. */
const linkIn = (html: string, text: string): HTMLAnchorElement => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const link = Array.from(doc.querySelectorAll("a")).find((a) => a.textContent.includes(text));
  if (!link) throw new Error(`no link with "${text}"`);
  return link;
};
const classOf = (html: string, text: string): string =>
  linkIn(html, text).getAttribute("class") ?? "";

/**
 * Design review D4 (P2-C close, DESIGN §13): text links on admin pages were smaller than 44px to touch and some only
 * showed they were links on hover (phones have none). Each is a 44px target (`hit-44`, or a 44px row) and looks like
 * a link at rest (an underline, or a chevron on a row).
 */
describe("[P2-11] admin text links are 44px touch targets that look like links at rest (D4)", () => {
  it("[P2-11] Overview: 'View all' carries hit-44 and an underline", () => {
    const html = renderToString(<OverviewBoard view={VIEW} />);
    const c = classOf(html, "View all");
    expect(c).toMatch(/\bhit-44\b/);
    expect(c).toMatch(/(^|\s)underline(\s|$)/);
  });

  it("[P2-11] Overview: an alert is a full row at least 44px tall with a chevron at rest", () => {
    const html = renderToString(<OverviewBoard view={VIEW} />);
    const c = classOf(html, "2 recovery requests waiting");
    expect(c).toMatch(/\bmin-h-11\b/);
    expect(linkIn(html, "2 recovery requests waiting").outerHTML).toContain("lucide-chevron-right");
  });

  it("[P4-08] Overview: the Fraud flags tile's links are 44px targets; each severity opens the list filtered", () => {
    const html = renderToString(<OverviewBoard view={VIEW} />);
    const c = classOf(html, "Open the monitor");
    expect(c).toMatch(/\bhit-44\b/);
    expect(c).toMatch(/(^|\s)underline(\s|$)/);
    const high = linkIn(html, "High");
    expect(high.getAttribute("href")).toBe("/admin/fraud?severity=high");
    expect(high.getAttribute("class")).toMatch(/\bmin-h-11\b/);
  });

  it("[P2-11] System: 'Older failed jobs' carries hit-44 and an underline", () => {
    const html = renderToString(<FailedJobsTable rows={[]} olderHref="/admin/system?before=x" />);
    const c = classOf(html, "Older failed jobs");
    expect(c).toMatch(/\bhit-44\b/);
    expect(c).toMatch(/(^|\s)underline(\s|$)/);
  });
});
