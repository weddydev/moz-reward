"use client";

import { Download } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { useHydrated } from "@/lib/use-hydrated";
import { markTagBatchAction, regenerateTagBatchAction, tagBatchStatusAction } from "./actions";
import {
  anyFinished,
  BATCH_POLL_MS,
  batchShopsLine,
  type BatchView,
  pluralTags,
  pollIds,
  shouldPoll,
} from "./view";

/**
 * The latest batches, newest first (P2-14): who made each and when, its shops and tags, where its tags are now,
 * the sheet (once generated), and "Mark shipped" / "Mark active" for the whole batch or one of its shops. While a
 * batch is generating, the page asks the light status read every 3 s (P2-16: never the audited page) and refreshes
 * once when one is ready; it stops when nothing is generating or after 10 minutes (view.ts). A batch still
 * generating 10 minutes on offers "Regenerate" (P2-16); one whose job failed for good says so and offers it at once
 * (fix-qa-1212).
 */
export function BatchesList({ batches }: { batches: BatchView[] }): React.JSX.Element {
  const router = useRouter();
  // A string key, so a refresh with the same generating batches doesn't restart the poll's 10 minutes; a new batch,
  // a finished one or a regenerated one changes it and restarts the poll.
  const pollKey = pollIds(batches).join(",");
  useEffect(() => {
    const ids = pollKey ? pollKey.split(",") : [];
    if (ids.length === 0) return;
    const started = Date.now();
    // Read through a function: the cleanup stops the poll between ticks, which TypeScript's narrowing of a flag
    // read inline can't see.
    const run = new AbortController();
    const stopped = (): boolean => run.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      if (stopped()) return;
      if (!shouldPoll(ids, Date.now() - started)) {
        // Time's up: one refresh, so a batch stuck since shows "Regenerate".
        router.refresh();
        return;
      }
      try {
        const res = await tagBatchStatusAction({ ids });
        if (stopped()) return;
        if (res.ok && anyFinished(ids, res.data)) {
          router.refresh();
          return;
        }
      } catch {
        // Offline for a moment: ask again on the next tick.
      }
      if (!stopped()) timer = setTimeout(() => void tick(), BATCH_POLL_MS);
    };
    timer = setTimeout(() => void tick(), BATCH_POLL_MS);
    return () => {
      run.abort();
      clearTimeout(timer);
    };
  }, [pollKey, router]);

  return (
    <SettingsCard title="Batches" description="The latest 50, newest first." testId="tag-batches">
      {batches.length === 0 ? (
        <EmptyState
          title="No batches yet"
          message="Make one above for a shop or a list of shops."
        />
      ) : (
        <ul aria-label="Tag batches" className="flex flex-col gap-4">
          {batches.map((b) => (
            <BatchRow key={b.id} batch={b} />
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

function BatchRow({ batch }: { batch: BatchView }): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [shop, setShop] = useState("");
  const [busy, setBusy] = useState<"shipped" | "active" | "regenerate" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function mark(to: "shipped" | "active"): Promise<void> {
    setBusy(to);
    setError(null);
    try {
      const res = await markTagBatchAction({ batchId: batch.id, shopId: shop || null, to });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      toast(
        res.data.moved === 0
          ? "Nothing to mark: those tags are already further on."
          : `${pluralTags(res.data.moved)} marked ${to}.`,
        "success",
      );
      router.refresh();
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(null);
    }
  }

  async function regenerate(): Promise<void> {
    setBusy("regenerate");
    setError(null);
    try {
      const res = await regenerateTagBatchAction({ batchId: batch.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      toast("Regenerating under your name. The sheet will be ready in a minute.", "success");
      router.refresh();
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(null);
    }
  }

  return (
    <li
      className="border-line flex flex-col gap-3 border-b pb-4 last:border-b-0 last:pb-0"
      data-testid="batch-row"
      data-batch-id={batch.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">
          {pluralTags(batch.tags)} · {batch.created}
        </span>
        <Badge
          tone={batch.ready ? "open" : batch.failed ? "danger" : "neutral"}
          data-testid="batch-state"
        >
          {batch.ready ? "Ready" : batch.failed ? "Couldn’t generate" : "Generating…"}
        </Badge>
      </div>
      <p className="text-small text-ink-2 [overflow-wrap:anywhere]">
        {batch.shops.length === 1 ? "Shop" : `${String(batch.shops.length)} shops`}{" "}
        <span className="font-mono">{batchShopsLine(batch.shops.map((s) => s.code))}</span> · by{" "}
        {batch.createdBy}
      </p>
      <p className="text-small" data-testid="batch-progress">
        {batch.progress}
      </p>
      {batch.ready ? (
        <fieldset
          disabled={!hydrated || busy !== null}
          data-hydrating={hydrated ? undefined : ""}
          className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        >
          <a
            href={`/api/admin/tag-batches/${batch.id}/sheet`}
            className="text-small inline-flex min-h-11 items-center gap-1 font-semibold underline underline-offset-2"
            aria-label={`Download the sheet for ${pluralTags(batch.tags)} (PDF)`}
            data-testid="batch-sheet"
          >
            <Icon icon={Download} size={16} />
            Sheet (PDF)
          </a>
          {batch.shops.length > 1 && (batch.canShip || batch.canActivate) ? (
            <Select
              label="Which tags"
              className="sm:min-w-56"
              value={shop}
              onChange={(e) => {
                setShop(e.target.value);
              }}
              options={[
                { value: "", label: "All shops" },
                ...batch.shops.map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` })),
              ]}
              data-testid="batch-shop"
            />
          ) : null}
          {batch.canShip ? (
            <Button
              size={46}
              variant="orbit"
              loading={busy === "shipped"}
              data-testid="batch-ship"
              onClick={() => void mark("shipped")}
            >
              Mark shipped
            </Button>
          ) : null}
          {batch.canActivate ? (
            <Button
              size={46}
              variant="orbit"
              loading={busy === "active"}
              data-testid="batch-activate"
              onClick={() => void mark("active")}
            >
              Mark active
            </Button>
          ) : null}
        </fieldset>
      ) : batch.canRegenerate ? (
        <fieldset
          disabled={!hydrated || busy !== null}
          data-hydrating={hydrated ? undefined : ""}
          className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center"
        >
          <p className="text-small text-ink-2" role={batch.failed ? "alert" : undefined}>
            {batch.failed
              ? "Couldn’t generate the tags and sheet. Regenerate it to try again under your name."
              : "Still generating after 10 minutes. Regenerate it to make the tags and sheet under your name."}
          </p>
          <Button
            size={46}
            variant="orbit"
            loading={busy === "regenerate"}
            data-testid="batch-regenerate"
            onClick={() => void regenerate()}
          >
            Regenerate
          </Button>
        </fieldset>
      ) : null}
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </li>
  );
}
