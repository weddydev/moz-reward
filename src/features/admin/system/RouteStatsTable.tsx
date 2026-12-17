"use client";

import { Fragment } from "react";
import { Badge } from "@/components/ui/Badge";
import { type Column, Table } from "@/components/ui/Table";
import type { RouteStatsCard, RouteStatsRow } from "./route-stats-view";

/**
 * A route may wrap only after a "/" (and at the space after the method), never inside a segment: `break-all`
 * squeezed the column to one letter a line at 320 px (staging, 17 Dec). The words stay whole for screen readers.
 */
function RouteText({ route }: { route: string }): React.JSX.Element {
  const parts = route.split("/");
  return (
    <span data-route className="[overflow-wrap:break-word]">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 ? (
            <>
              /<wbr />
            </>
          ) : null}
        </Fragment>
      ))}
    </span>
  );
}

const COLUMNS: ReadonlyArray<Column<RouteStatsRow>> = [
  { key: "route", header: "Route", cell: (r) => <RouteText route={r.route} /> },
  { key: "rate", header: "Per minute", cell: (r) => r.perMinute, align: "right", numeric: true },
  { key: "requests", header: "Requests", cell: (r) => r.requests, align: "right", numeric: true },
  {
    key: "p95",
    header: "p95",
    align: "right",
    cell: (r) => (r.slow ? <Badge tone="warning">{r.p95}</Badge> : r.p95),
  },
  {
    key: "errors",
    header: "Server errors",
    align: "right",
    cell: (r) => (r.failing ? <Badge tone="warning">{r.errors}</Badge> : r.errors),
  },
];

const NOTE: Record<RouteStatsCard["state"], string | null> = {
  ok: null,
  stale:
    "These figures are more than 3 minutes old: the worker may be down or unable to read the access log (RUNBOOK “Reading the System page”).",
  never:
    "No request figures yet. The worker reads the web server's access log every minute; locally there is no access log.",
  unavailable: "Request figures unavailable: Redis is not answering.",
};

/**
 * P5-12 (C-305): request rate, p95 latency and server-error rate per route over the last hour (System page).
 * Client only because the Table primitive has a density toggle.
 */
export function RouteStatsTable({ card }: { card: RouteStatsCard }): React.JSX.Element {
  const note = NOTE[card.state];
  return (
    <section
      aria-labelledby="route-stats-title"
      className="flex flex-col gap-2"
      data-testid="route-stats"
    >
      <h2 id="route-stats-title" className="text-h3">
        Requests, last hour
      </h2>
      <p className="text-small text-ink-2">
        Per route, from the web server&apos;s access log (read {card.readAgo}). p95 is the upper
        bound of its latency band; server errors are 5xx answers.
      </p>
      {note ? (
        <p role={card.state === "stale" ? "alert" : undefined} className="m-note">
          {note}
        </p>
      ) : null}
      <Table
        caption="Requests per route, last hour"
        captionHidden
        columns={COLUMNS}
        rows={card.rows}
        rowKey={(r) => r.route}
        empty={<p className="text-small text-ink-2 p-4">No requests in the last hour.</p>}
      />
      {card.more > 0 ? (
        <p className="text-small text-ink-2">
          {card.more} quieter {card.more === 1 ? "route" : "routes"} not shown.
        </p>
      ) : null}
    </section>
  );
}
