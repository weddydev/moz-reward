"use client";

import { Check, Clock, WifiOff, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { RadioGroup } from "@/components/ui/Radio";
import { SidePanel } from "@/components/ui/SidePanel";
import { TextArea } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import { REJECT_NOTE_MAX, REJECT_REASONS, type RejectReason } from "@/lib/requests";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { useOnline } from "@/lib/use-online";
import { rejectRequestAction } from "./actions";
import { ApproveForm, STALE_CODES, useOnce } from "./ApproveForm";
import { useArrivals } from "./use-arrivals";
import { useDecided } from "./use-decided";
import { type QueueRow, REJECT_REASON_LABELS } from "./view";
import type { ArrivalRow } from "./arrivals";
import "./requests.css";

export const QUEUE_EMPTY_TITLE = "No open requests";
export const QUEUE_EMPTY_TEXT =
  "When a customer asks for gold, their request shows here straight away.";

/** P2-02 "offline counter": decisions need the server, so the queue holds them and says why. */
export const QUEUE_OFFLINE_TEXT =
  "You're offline. Approving and rejecting need a connection, so they wait until you're back online.";

/**
 * Above the Overview queue and the Requests board: says so while the browser is offline. The live region stays
 * mounted and only its text changes, so screen readers announce going offline (a region mounted with its text is
 * often skipped).
 */
export function QueueOfflineNotice({ offline }: { offline: boolean }): React.JSX.Element {
  return (
    <div role="status">
      {offline ? (
        <p
          className="text-small text-ink-2 mb-3 flex items-center gap-2"
          data-testid="requests-offline"
        >
          <Icon icon={WifiOff} size={16} />
          {QUEUE_OFFLINE_TEXT}
        </p>
      ) : null}
    </div>
  );
}

export const REASON_OPTIONS = REJECT_REASONS.map((value) => ({
  value,
  label: REJECT_REASON_LABELS[value],
}));

type Panel = { kind: "approve" | "reject"; row: QueueRow } | null;

/**
 * The team's open points requests (P1-12, PRODUCT §5; minimal approve UI, the full page is P2). Each row: name,
 * member ID, time, visits; Approve (amount spent and items) and Reject (a preset reason and a team-only note) open
 * a side panel from 1024 px and a bottom sheet on phones. An award waiting for the owner shows its proposal; the
 * owner approves it (amount editable) or rejects it, staff see it waiting. The page's realtime stream refreshes
 * the list when a request arrives or is decided elsewhere.
 */
export function RequestsQueue({
  shopId,
  rows,
  all,
}: {
  shopId: string;
  /** The rows drawn: the first of `all` (the Overview shows five). */
  rows: readonly QueueRow[];
  /** Every open request loaded, oldest first, ids and times only: arrivals are diffed on it, so a row that moves
   * up into view isn't one (P2-A close code review M1). Defaults to `rows`. */
  all?: readonly ArrivalRow[];
}): React.JSX.Element {
  const [panel, setPanel] = useState<Panel>(null);
  const { open, decided } = useDecided(rows);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const online = useOnline();
  // DESIGN §8.7: a request that arrives while the Overview is open slides in with the soft glow, as on Requests.
  const arrived = useArrivals(all ?? rows, "queue", true, rows.length);
  const Overlay = desktop ? SidePanel : BottomSheet;
  const close = (): void => {
    setPanel(null);
  };

  return (
    <>
      <QueueOfflineNotice offline={!online} />
      {open.length === 0 ? (
        <Card data-testid="requests-empty">
          <EmptyState title={QUEUE_EMPTY_TITLE} message={QUEUE_EMPTY_TEXT} />
        </Card>
      ) : (
        <ul aria-label="Open requests" className="flex flex-col gap-3" data-testid="requests-list">
          {open.map((row) => (
            <RequestRow
              key={row.id}
              row={row}
              arrived={arrived.has(row.id)}
              offline={!online}
              onApprove={() => {
                setPanel({ kind: "approve", row });
              }}
              onReject={() => {
                setPanel({ kind: "reject", row });
              }}
            />
          ))}
        </ul>
      )}
      <Overlay
        open={panel?.kind === "approve"}
        onClose={close}
        historyBack
        title={
          panel?.row.status === "awaiting_owner" ? "Approve over-limit award" : "Approve visit"
        }
        description={panel ? who(panel.row) : undefined}
      >
        {panel?.kind === "approve" ? (
          <ApproveForm
            key={panel.row.id}
            shopId={shopId}
            row={panel.row}
            pad={!desktop}
            onDone={close}
            onRecorded={() => {
              decided(panel.row);
            }}
          />
        ) : null}
      </Overlay>
      <Overlay
        open={panel?.kind === "reject"}
        onClose={close}
        historyBack
        title="Reject request"
        description={panel ? who(panel.row) : undefined}
      >
        {panel?.kind === "reject" ? (
          <RejectForm
            key={panel.row.id}
            shopId={shopId}
            row={panel.row}
            onDone={close}
            onRecorded={() => {
              decided(panel.row);
            }}
          />
        ) : null}
      </Overlay>
    </>
  );
}

export const who = (row: QueueRow): string =>
  [row.name, row.memberId, `asked at ${row.requestedAt}`].filter(Boolean).join(" · ");

function RequestRow({
  row,
  arrived,
  offline,
  onApprove,
  onReject,
}: {
  row: QueueRow;
  /** Arrived live while the page was open (the §8.7 slide-in and glow). */
  arrived: boolean;
  /** Held while offline (the queue says why above the list). */
  offline: boolean;
  onApprove: () => void;
  onReject: () => void;
}): React.JSX.Element {
  return (
    <li data-arrived={arrived ? "" : undefined}>
      <Card
        className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-6"
        data-testid="request-row"
        data-request-id={row.id}
        data-status={row.status}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-h3 truncate" data-testid="request-name">
              {row.name}
            </p>
            {row.memberId ? (
              <span className="text-small text-ink-2 font-mono" data-testid="request-member-id">
                {row.memberId}
              </span>
            ) : null}
            {row.status === "awaiting_owner" ? (
              <Badge tone="warning" icon={<Icon icon={Clock} size={14} />}>
                Needs the owner
              </Badge>
            ) : null}
          </div>
          <p className="text-small text-ink-2">
            <time dateTime={row.requestedIso}>{row.requestedAt}</time> · {row.visits}
            {row.lastVisit ? ` · ${row.lastVisit}` : ""}
          </p>
          {row.proposal ? (
            <p className="text-small" data-testid="request-proposal">
              Proposed: {row.proposal.text}
            </p>
          ) : null}
        </div>
        {row.canDecide ? (
          <div className="flex shrink-0 gap-2">
            <Button
              size={46}
              icon={<Icon icon={Check} size={18} />}
              aria-label={`Approve ${row.name}`}
              disabled={offline}
              onClick={onApprove}
            >
              Approve
            </Button>
            <Button
              size={46}
              variant="ghost"
              icon={<Icon icon={X} size={18} />}
              aria-label={`Reject ${row.name}`}
              disabled={offline}
              onClick={onReject}
            >
              Reject
            </Button>
          </div>
        ) : (
          <p className="text-small text-ink-2" data-testid="request-waiting">
            {row.waiting}
          </p>
        )}
      </Card>
    </li>
  );
}

export function RejectForm({
  shopId,
  row,
  onDone,
  onRecorded,
}: {
  shopId: string;
  row: QueueRow;
  onDone: () => void;
  /** The rejection is on the server: the list takes the request off before the page refreshes. */
  onRecorded?: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const once = useOnce();
  const [reason, setReason] = useState<RejectReason | undefined>();
  const [note, setNote] = useState("");
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  const submit = (): Promise<boolean> =>
    once(async () => {
      if (!reason) {
        setReasonError("Choose a reason.");
        return false;
      }
      setPending(true);
      try {
        const trimmed = note.trim();
        // Only the call is guarded (code review M2): a throw never reached the server, so the request is still open.
        const sent = await withNetworkGuard(() =>
          rejectRequestAction({
            shopId,
            requestId: row.id,
            reason,
            note: trimmed === "" ? null : trimmed,
          }),
        );
        if (!sent.ok) {
          toast(sent.message, "error");
          return false;
        }
        const res = sent.value;
        if (!res.ok) {
          toast(res.error.message, "error");
          if (STALE_CODES.has(res.error.code)) {
            onDone();
            router.refresh();
          }
          return false;
        }
        toast(`Request from ${row.name} rejected.`, "success");
        onRecorded?.();
        onDone();
        router.refresh();
        return true;
      } finally {
        setPending(false);
      }
    });

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="reject-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <RadioGroup<RejectReason>
        label="Reason"
        name="reason"
        options={REASON_OPTIONS}
        {...(reason ? { value: reason } : {})}
        onChange={(v) => {
          setReason(v);
          setReasonError(undefined);
        }}
        error={reasonError}
      />
      <TextArea
        label="Note (optional)"
        name="note"
        rows={3}
        maxLength={REJECT_NOTE_MAX}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
        }}
        hint="Only your team sees this note."
      />
      <Button
        type="submit"
        variant="destructive"
        block
        loading={pending}
        data-testid="reject-submit"
      >
        Reject request
      </Button>
    </form>
  );
}
