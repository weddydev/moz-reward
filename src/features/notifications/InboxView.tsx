"use client";

import { Bell, Gift, Settings, Store, Tag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { chipClasses } from "@/components/ui/chip-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { withNetworkGuard } from "@/features/auth/network";
import { cx } from "@/lib/cx";
import { formatDateTime } from "@/lib/format-date";
import {
  INBOX_FILTER_LABELS,
  INBOX_FILTERS,
  INBOX_PATH,
  INBOX_SETTINGS_PATH,
  type InboxDayGroup,
  type InboxFilter,
  type InboxGroup,
  type InboxItem,
  inboxDayGroup,
  inboxHref,
  inboxShopLine,
  inboxTime,
  opensInInbox,
  type UnreadCounts,
} from "@/lib/notification-inbox";
import { DESKTOP_QUERY } from "@/lib/use-media-query";
import { markAllNotificationsReadAction, markNotificationReadAction } from "./actions";

const GROUP_ICON: Record<InboxGroup | "none", typeof Bell> = {
  offers: Tag,
  rewards: Gift,
  shops: Store,
  none: Bell,
};

const LINK = "hit-44 text-small text-gold-deep font-semibold underline underline-offset-4";

function Avatar({ group }: { group: InboxGroup | null }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="bg-champagne text-gold-deep grid size-11 shrink-0 place-items-center rounded-full"
    >
      <Icon icon={GROUP_ICON[group ?? "none"]} size={20} />
    </span>
  );
}

function groupRows(items: readonly InboxItem[], now: Date): Array<[InboxDayGroup, InboxItem[]]> {
  const out: Array<[InboxDayGroup, InboxItem[]]> = [];
  for (const item of items) {
    const g = inboxDayGroup(new Date(item.createdAt), now);
    const last = out.at(-1);
    if (last && last[0] === g) last[1].push(item);
    else out.push([g, [item]]);
  }
  return out;
}

/** Desktop shows the opened row in the panel; phones go straight to what the row is about. */
const desktop = (): boolean => window.matchMedia(DESKTOP_QUERY).matches;

/**
 * The notification inbox (P3-07; DESIGN §15 screen 13, reference m13/d13): filter chips with unread counts, rows grouped
 * by UK day with unread dots, Mark all read, and from 1024px the list in the middle and the opened row in a panel on the
 * right. Opening a row marks it read (an action; nothing is written while the page renders). The server re-reads the
 * counts after each change, so the Wallet bell and the rail agree.
 */
export function InboxView({
  filter,
  items,
  unread,
  selected,
  next,
  paged,
  now,
}: {
  filter: InboxFilter;
  items: readonly InboxItem[];
  unread: UnreadCounts;
  selected: InboxItem | null;
  next: string | null;
  paged: boolean;
  now: string;
}): React.JSX.Element {
  const router = useRouter();
  const at = new Date(now);
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const [allRead, setAllRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isUnread = (item: InboxItem): boolean => item.unread && !allRead && !read.has(item.id);
  const unreadAll = allRead ? 0 : unread.all;

  async function markRead(id: string): Promise<void> {
    setRead((s) => new Set(s).add(id));
    const res = await withNetworkGuard(() => markNotificationReadAction({ id }));
    if (res.ok && res.value.ok) {
      router.refresh();
      return;
    }
    // Not saved (offline, or refused): the dot comes back, as a reload would show (P3-C close Q4).
    setRead((s) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    });
  }

  async function markAll(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await withNetworkGuard(() => markAllNotificationsReadAction({}));
    setBusy(false);
    const message = !res.ok ? res.message : !res.value.ok ? res.value.error.message : null;
    if (message) {
      setError(message);
      return;
    }
    setAllRead(true);
    router.refresh();
  }

  // A row opened from the list moves focus to its detail, so a screen reader hears it (P3-C close D4); a link
  // straight to `?id=` (first load) leaves focus where the browser put it.
  const clicked = useRef<string | null>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!selected || clicked.current !== selected.id) return;
    clicked.current = null;
    detailTitle.current?.focus();
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once per opened row

  // A row opened from a link (`?id=`) is read once it is shown.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!selected || !selected.unread || opened.current === selected.id) return;
    opened.current = selected.id;
    void markRead(selected.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened row
  }, [selected?.id]);

  const groups = groupRows(items, at);
  return (
    <div
      data-page="notifications"
      className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 pt-6 pb-10 lg:px-8 lg:pt-10"
    >
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">Notifications</h1>
          <p className="text-body text-ink-2">Updates from your shops, rewards and Moz Rewards.</p>
        </div>
        <div className="flex items-center gap-1">
          {unreadAll > 0 ? (
            <Button
              variant="ghost"
              size={46}
              loading={busy}
              onClick={() => void markAll()}
              data-testid="inbox-mark-all"
            >
              Mark all read
            </Button>
          ) : null}
          <TransitionLink
            href={INBOX_SETTINGS_PATH}
            aria-label="Notification settings"
            className="m-ico-btn"
            data-testid="inbox-settings"
          >
            <Icon icon={Settings} />
          </TransitionLink>
        </div>
      </header>
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
      <nav aria-label="Filter notifications">
        <ul className="-mx-4 flex [scrollbar-width:none] gap-2 overflow-x-auto px-4 py-0.5 md:mx-0 md:flex-wrap md:px-0">
          {INBOX_FILTERS.map((key) => {
            const n = allRead ? 0 : unread[key];
            return (
              <li key={key} className="shrink-0">
                <TransitionLink
                  href={inboxHref({ filter: key })}
                  scroll={false}
                  className={chipClasses(key === filter)}
                  aria-current={key === filter ? "page" : undefined}
                  data-testid={`inbox-filter-${key}`}
                >
                  <Icon icon={GROUP_ICON[key === "all" ? "none" : key]} size={16} />
                  {INBOX_FILTER_LABELS[key]}
                  {n > 0 ? (
                    <span className="tabular">
                      ({n > 99 ? "99+" : n}
                      <span className="sr-only"> unread</span>)
                    </span>
                  ) : null}
                </TransitionLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
        <section
          aria-label="Your notifications"
          className="flex min-w-0 flex-col gap-4"
          data-testid="inbox-list"
        >
          {items.length === 0 ? (
            <Card>
              {filter === "all" && !paged ? (
                <EmptyState
                  title="No notifications yet"
                  message="News from your shops, your rewards and your account will show here."
                />
              ) : (
                <EmptyState
                  title="Nothing here"
                  message={`No ${INBOX_FILTER_LABELS[filter].toLowerCase()} notifications.`}
                  action={
                    <TransitionLink href={INBOX_PATH} className={LINK}>
                      Show all notifications
                    </TransitionLink>
                  }
                />
              )}
            </Card>
          ) : (
            groups.map(([heading, rows]) => (
              <div key={heading} className="flex flex-col gap-2">
                <h2 className="text-h3">{heading}</h2>
                <ul className="flex flex-col gap-2">
                  {rows.map((item) => {
                    const unreadRow = isUnread(item);
                    const current = selected?.id === item.id;
                    const here = inboxHref({ filter, id: item.id });
                    const inPlace = opensInInbox(item);
                    const shopLine = inboxShopLine(item);
                    return (
                      <li key={item.id}>
                        <TransitionLink
                          href={inPlace ? here : item.path}
                          prefetch={false}
                          aria-current={current ? "true" : undefined}
                          data-testid="inbox-row"
                          data-unread={unreadRow ? "" : undefined}
                          className={cx(
                            "pressable flex items-start gap-3 rounded-md border p-4",
                            // `.m-placed`'s own background would beat a utility: the opened row drops it.
                            current ? "border-gold bg-champagne" : "m-placed border-line",
                          )}
                          onClick={(e) => {
                            if (unreadRow) {
                              opened.current = item.id;
                              void markRead(item.id);
                            }
                            if (inPlace || desktop()) clicked.current = item.id;
                            if (!desktop()) return;
                            e.preventDefault();
                            router.push(here, { scroll: false });
                          }}
                        >
                          <Avatar group={item.group} />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            {/* Below 640px the time goes under the title, so a long title keeps the row's width
                                (P3-C close Q3: at 320 an 80-character shop name broke mid-word in ~100px). */}
                            <span className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                              <span
                                className="text-h3 line-clamp-3 min-w-0 [overflow-wrap:break-word]"
                                data-testid="inbox-row-title"
                              >
                                {item.title}
                              </span>
                              <span
                                className="text-small text-ink-2 tabular shrink-0"
                                data-testid="inbox-row-time"
                              >
                                {inboxTime(new Date(item.createdAt), at)}
                              </span>
                            </span>
                            <span
                              dir="auto"
                              className="text-small text-ink-2 line-clamp-2 [overflow-wrap:anywhere]"
                            >
                              {item.body}
                            </span>
                            {shopLine ? (
                              <span className="text-small text-ink-2 truncate">{shopLine}</span>
                            ) : null}
                          </span>
                          {/* The slot is always there, so a read row's time lines up with an unread one's
                              (P3-14 design L3); only an unread row shows the dot and says so. */}
                          <span
                            className={cx(
                              "mt-2 flex shrink-0 items-center",
                              !unreadRow && "invisible",
                            )}
                            data-testid={unreadRow ? "inbox-unread-dot" : undefined}
                            aria-hidden={unreadRow ? undefined : true}
                          >
                            <span aria-hidden="true" className="bg-gold size-2.5 rounded-full" />
                            {unreadRow ? <span className="sr-only">Unread</span> : null}
                          </span>
                        </TransitionLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
          {paged || next ? (
            <nav aria-label="Pages" className="flex flex-wrap justify-between gap-4">
              {paged ? (
                <TransitionLink href={inboxHref({ filter })} className={LINK}>
                  Back to the newest
                </TransitionLink>
              ) : null}
              {next ? (
                <TransitionLink href={inboxHref({ filter, before: next })} className={LINK}>
                  Show older notifications
                </TransitionLink>
              ) : null}
            </nav>
          ) : null}
        </section>
        <aside
          aria-label="Notification"
          className={cx(
            "lg:sticky lg:top-6",
            selected ? "order-first lg:order-none" : "hidden lg:block",
          )}
        >
          <Card className="flex flex-col gap-4 p-6" data-testid="inbox-detail">
            {selected ? (
              <>
                <div className="flex items-start gap-3">
                  <Avatar group={selected.group} />
                  <div className="flex min-w-0 flex-col">
                    <p className="text-body font-semibold">{selected.shopName ?? "Moz Rewards"}</p>
                    <p className="text-small text-ink-2">
                      {formatDateTime(new Date(selected.createdAt))}
                    </p>
                  </div>
                </div>
                <h2
                  ref={detailTitle}
                  tabIndex={-1}
                  className="text-h2 [overflow-wrap:anywhere] outline-none"
                  data-testid="inbox-detail-title"
                >
                  {selected.title}
                </h2>
                <p dir="auto" className="text-body [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {selected.body}
                </p>
                {selected.path !== INBOX_PATH ? (
                  <TransitionLink
                    href={selected.path}
                    className={buttonClasses({ className: "self-start" })}
                    data-testid="inbox-detail-open"
                  >
                    Open
                  </TransitionLink>
                ) : null}
              </>
            ) : (
              <EmptyState
                title="Choose a notification"
                message="Open one from the list to read it here."
              />
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
