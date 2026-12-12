"use client";

import { Download, Nfc, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SoftBreaks } from "@/components/ui/SoftBreaks";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toast";
import { PlanLock, PlanLockNotice } from "@/features/dashboard/PlanLock";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { KIT_KINDS, KIT_LABELS, type KitFileState, type KitKind } from "@/lib/kit";
import { prepareKitAction, requestTagReplacementAction, retryKitAction } from "./actions";

/** How often the page asks again while a file is being prepared, and how many times before it stops asking. */
export const KIT_POLL_MS = 3_000;
export const KIT_MAX_POLLS = 20;

export type KitTagView = {
  id: string;
  /** Already formatted: the hardware UID as a phone shows it, else the tag ID (`tagLabel`, P2-14). */
  label: string;
  status: "active" | "replacement_requested" | "replacement_sent";
  /** Already formatted (`7 Nov 2026`), or null when no visit has arrived from the tag yet. */
  lastArrival: string | null;
};

const STATUS: Record<KitTagView["status"], { label: string; tone: BadgeTone }> = {
  active: { label: "Active", tone: "open" },
  replacement_requested: { label: "Replacement requested", tone: "warning" },
  replacement_sent: { label: "New tag on its way", tone: "business" },
};

type KitFiles = Record<KitKind, KitFileState>;

/** Nothing left to wait for: every file is ready or failed for good (fix-qa-1212: a failed one never spins). */
const settled = (files: KitFiles): boolean => KIT_KINDS.every((k) => files[k] !== "preparing");

/**
 * Asks for the files the shop doesn't have yet and keeps asking every KIT_POLL_MS until none is being prepared,
 * at most KIT_MAX_POLLS times (the worker may be down: the page then says so and offers to check again, never
 * hangs). `retryFile` is a failed file's Try again: the server decides whether it may be asked for again.
 */
function useKitFiles(
  shopId: string,
  initial: KitFiles,
): {
  files: KitFiles;
  gaveUp: boolean;
  retry: () => void;
  retryFile: (kind: KitKind) => Promise<boolean>;
} {
  const [files, setFiles] = useState(initial);
  const [gaveUp, setGaveUp] = useState(false);
  const [round, setRound] = useState(0);
  const ready = settled(files);

  useEffect(() => {
    if (ready) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const tick = async (): Promise<void> => {
      const res = await prepareKitAction({ shopId }).catch(() => null);
      if (stopped) return;
      polls += 1;
      if (res?.ok) {
        setFiles(res.data);
        if (settled(res.data)) return;
      }
      if (polls >= KIT_MAX_POLLS) {
        setGaveUp(true);
        return;
      }
      timer = setTimeout(() => void tick(), KIT_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // `round` restarts the asking after "Check again"; `ready` stops it.
  }, [shopId, ready, round]);

  const retry = (): void => {
    setGaveUp(false);
    setRound((n) => n + 1);
  };
  return {
    files,
    gaveUp: gaveUp && !ready,
    retry,
    retryFile: async (kind) => {
      const res = await retryKitAction({ shopId, kind }).catch(() => null);
      if (!res?.ok) {
        toast(res?.error.message ?? "Couldn’t reach Moz Rewards. Please try again.", "error");
        return false;
      }
      setFiles(res.data);
      retry();
      return true;
    },
  };
}

function FileTile({
  shopId,
  kind,
  state,
  onRetry,
}: {
  shopId: string;
  kind: KitKind;
  state: KitFileState;
  onRetry: (kind: KitKind) => Promise<boolean>;
}): React.JSX.Element {
  const label = KIT_LABELS[kind];
  // One Try again at a time: a double tap must not send twice (the server allows one retry per failed job).
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  async function tryAgain(): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      return await onRetry(kind);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <li
      className="border-line flex flex-col gap-3 rounded-[var(--r-md)] border p-4"
      data-testid={`kit-file-${kind}`}
      data-state={state}
    >
      <div className="flex items-start gap-3">
        <span className="bg-champagne text-gold-deep grid size-10 shrink-0 place-items-center rounded-full">
          <Printer aria-hidden size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-body font-semibold">{label.title}</h3>
          <p className="text-small text-ink-2">{label.detail}</p>
        </div>
      </div>
      {state === "ready" ? (
        <a
          href={`/api/shops/${shopId}/kit/${kind}`}
          className={buttonClasses({ size: 46, variant: "orbit" })}
          data-testid={`kit-download-${kind}`}
        >
          <Download aria-hidden size={18} />
          Download PDF
        </a>
      ) : state === "failed" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-small text-ink-2" role="alert" data-testid={`kit-failed-${kind}`}>
            Couldn’t prepare the file.
          </p>
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            loading={busy}
            onClick={tryAgain}
            data-testid={`kit-retry-${kind}`}
          >
            Try again
          </Button>
        </div>
      ) : (
        <p
          className="text-small text-ink-2 flex h-[46px] items-center gap-2"
          role="status"
          data-testid={`kit-preparing-${kind}`}
        >
          <Spinner size={16} />
          Being prepared…
        </p>
      )}
    </li>
  );
}

function TagRow({
  shopId,
  tag,
  canRequest,
}: {
  shopId: string;
  tag: KitTagView;
  canRequest: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const status = STATUS[tag.status];
  // One request at a time: a double tap must not send twice (P2-C close QA Q7). The ref closes the gap before
  // React re-renders the button as loading.
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  async function request(): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      return await send();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function send(): Promise<boolean> {
    const res = await requestTagReplacementAction({ shopId, tagId: tag.id });
    if (!res.ok) {
      toast(res.error.message, "error");
      return false;
    }
    toast(
      res.data === "requested"
        ? "Replacement requested. We’ll post you a new tag."
        : "A replacement is already on its way.",
      "success",
    );
    router.refresh();
    return true;
  }
  return (
    <li
      className="border-line flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between"
      data-testid="kit-tag"
      data-status={tag.status}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-body font-semibold tabular-nums">{tag.label}</span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        <p className="text-small text-ink-2" data-testid="kit-tag-last">
          {tag.lastArrival ? `Last tap: ${tag.lastArrival}` : "No taps yet"}
        </p>
      </div>
      {canRequest && tag.status === "active" ? (
        <Button
          variant="ghost"
          size={46}
          celebrate={false}
          resultLabel="Requested"
          loading={busy}
          onClick={request}
          data-testid="kit-tag-replace"
        >
          Request a replacement
        </Button>
      ) : null}
    </li>
  );
}

/**
 * The QR & NFC kit page (P2-06, PRODUCT §14): the two print files, the shop code and link every tag carries, and
 * the shop's NFC tags with their status, last tap and (owner only) a replacement request.
 */
export function KitBoard({
  shopId,
  shopCode,
  nfcUrl,
  files: initialFiles,
  tags,
  canRequestReplacement,
  planLock = null,
}: {
  shopId: string;
  shopCode: string;
  nfcUrl: string;
  files: Record<KitKind, KitFileState>;
  tags: KitTagView[];
  canRequestReplacement: boolean;
  /** P2-10: why the plan pauses replacement requests (the buttons are disabled), or null. */
  planLock?: string | null;
}): React.JSX.Element {
  const { files, gaveUp, retry, retryFile } = useKitFiles(shopId, initialFiles);
  return (
    <>
      <SettingsCard
        title="Print files"
        description="Gold-framed PDFs with your shop’s QR code. Print them at home or at a print shop."
        testId="kit-files"
        footer={
          gaveUp ? (
            <>
              <p className="text-small text-ink-2" role="status" data-testid="kit-slow">
                Still being prepared. This can take a minute or two.
              </p>
              <Button variant="ghost" size={46} celebrate={false} onClick={retry}>
                Check again
              </Button>
            </>
          ) : undefined
        }
      >
        <ul className="grid gap-3 sm:grid-cols-2">
          {KIT_KINDS.map((kind) => (
            <FileTile
              key={kind}
              shopId={shopId}
              kind={kind}
              state={files[kind]}
              onRetry={retryFile}
            />
          ))}
        </ul>
      </SettingsCard>

      <SettingsCard
        title="Shop code"
        description="Customers can type this code if they can’t tap or scan."
        testId="kit-code"
      >
        <div className="flex flex-col gap-2">
          <p
            className="text-h2 font-semibold tracking-[0.18em] tabular-nums"
            data-testid="kit-shop-code"
          >
            {shopCode}
          </p>
          <p className="text-small text-ink-2">
            Every tag opens{" "}
            <span className="text-ink">
              <SoftBreaks text={nfcUrl} />
            </span>
          </p>
        </div>
      </SettingsCard>

      <SettingsCard
        title="NFC tag"
        description="The tag at your counter. Customers tap it with their phone to open your shop page."
        testId="kit-tags"
      >
        {tags.length === 0 ? (
          <EmptyState
            illustration={<Nfc aria-hidden size={32} className="text-gold-deep" />}
            title="No tag yet"
            message="The Moz Rewards team sets up your tag when your shop is activated."
          />
        ) : (
          <div className="flex flex-col gap-4">
            {canRequestReplacement ? <PlanLockNotice reason={planLock} /> : null}
            {/* The fieldset wraps the list (a <ul> may only hold <li>, axe "list"). */}
            <PlanLock reason={planLock}>
              <ul className="flex flex-col gap-4">
                {tags.map((tag) => (
                  <TagRow
                    key={tag.id}
                    shopId={shopId}
                    tag={tag}
                    canRequest={canRequestReplacement}
                  />
                ))}
              </ul>
            </PlanLock>
          </div>
        )}
      </SettingsCard>
    </>
  );
}
