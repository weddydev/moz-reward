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
import { markTagBatchAction } from "./actions";
import { batchShopsLine, type BatchView, pluralTags } from "./view";

/** How often the page asks again while a batch is being generated, and how many times before it stops asking. */
export const BATCH_POLL_MS = 3_000;
export const BATCH_MAX_POLLS = 20;

/**
 * The latest batches, newest first (P2-14): who made each and when, its shops and tags, where its tags are now,
 * the sheet (once generated), and "Mark shipped" / "Mark active" for the whole batch or one of its shops. While a
 * batch is generating the page refreshes itself every 3 s (at most 20 times).
 */
export function BatchesList({ batches }: { batches: BatchView[] }): React.JSX.Element {
  const router = useRouter();
  const generating = batches.some((b) => !b.ready);
  const [polls, setPolls] = useState(0);
  useEffect(() => {
    if (!generating || polls >= BATCH_MAX_POLLS) return;
    const t = setTimeout(() => {
      setPolls((n) => n + 1);
      router.refresh();
    }, BATCH_POLL_MS);
    return () => {
      clearTimeout(t);
    };
  }, [generating, polls, router]);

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
  const [busy, setBusy] = useState<"shipped" | "active" | null>(null);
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
        <Badge tone={batch.ready ? "open" : "neutral"}>
          {batch.ready ? "Ready" : "Generating…"}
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
      ) : null}
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </li>
  );
}
