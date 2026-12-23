"use client";

import { Camera, CameraOff, Flashlight, Search, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { TransitionLink } from "@/components/motion";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { leaveSheets } from "@/components/ui/sheet-history";
import { SidePanel } from "@/components/ui/SidePanel";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { ConfirmCodeForm } from "@/features/rewards/ConfirmCodeForm";
import { newId } from "@/lib/id";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { useOnline } from "@/lib/use-online";
import { useUpdateHold } from "@/lib/use-update-hold";
import type { MemberRef } from "@/server/services/member-qr";
import { setTorch, startCamera, stopCamera } from "./camera";
import { watchCameraPermission } from "./camera-permission";
import { CameraBlockedSheet } from "./CameraBlockedSheet";
import { MEMBER_ID_TYPING, readScanText, typedMemberId } from "./scan-text";
import { refusalMessage, SCAN_COPY, scanRow, type VerifyFound } from "./view";
import { verifyMemberQrAction } from "../member-card/actions";
import { scanAwardAction } from "../requests/actions";
import { ApproveForm, type PreviewInputs } from "../requests/ApproveForm";
import type { Decoder } from "./decoder";
import "./scan.css";

type Cam = "idle" | "starting" | "live" | "blocked" | "dismissed" | "unavailable";
type Found = { ref: MemberRef; member: VerifyFound; key: string };

/** How often a frame is read while the camera is live; the native detector and the worker both keep up. */
const READ_EVERY_MS = 150;
/** No code read for this long: suggest light, distance, the torch or typing the ID ("poor light"). */
const HINT_AFTER_MS = 8_000;
/** The same unusable code isn't checked again for this long (the camera sees it many times a second). */
const SAME_CODE_MS = 3_000;
export const AWARDED_AGAIN =
  "Gold was just awarded for this member QR. For another visit, ask the customer to refresh their card.";

const requestHref = (open: NonNullable<VerifyFound["openRequest"]>): string =>
  `/dashboard/requests?${open.awaitingOwner ? "tab=awaiting&" : ""}approve=${open.id}`;

/**
 * The member scanner (P2-02, PRODUCT §5 "Member QR scan", §18; DESIGN §11, §15 screen 18). Staff point the camera
 * at a customer's member QR, or type the member ID from an offline card. The token or ID is verified on the
 * server for this shop (only a current member gets a name back), then the award panel opens: the Requests
 * approve form, which awards through `scanAwardAction` (a `source = 'scan'` request decided at once, every award
 * guard applied; the server re-verifies the token, design check M5). A member with a request already waiting
 * is sent to that request instead. The browser asks for the camera when the page opens; it stops when the page
 * is hidden, and isn't asked for or read offline, where awards can't be made.
 */
export function MemberScanner({
  shopId,
  role,
  preview,
  country,
}: {
  shopId: string;
  role: "owner" | "staff";
  preview: PreviewInputs;
  /** DI-03: the shop's country: the last visit's date is on its calendar (none: the UK). */
  country?: string;
}): React.JSX.Element {
  const router = useRouter();
  useUpdateHold("member-scanner", true);
  const online = useOnline();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const Overlay = desktop ? SidePanel : BottomSheet;

  const [cam, setCam] = useState<Cam>("starting");
  const [torch, setTorchState] = useState<{ supported: boolean; on: boolean }>({
    supported: false,
    on: false,
  });
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [decoderKind, setDecoderKind] = useState<Decoder["kind"] | null>(null);

  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const decoder = useRef<Decoder | null>(null);
  const last = useRef<{ text: string; at: number } | null>(null);
  const resume = useRef(false);
  const prompting = useRef(false);
  /** The person still wants the camera: false once stopped or away, whatever the open prompt answers. */
  const wanted = useRef(false);
  const busy = useRef(false);
  /** Tokens awarded on this page: still in front of the camera after the panel closes, they never reopen it. */
  const awarded = useRef(new Set<string>());
  /**
   * Tokens the server refused (expired, invalid, not a member, own card), with the answer: a refused QR left in
   * front of the camera is answered from here, never sent again, so it can't use up the verify limits.
   */
  const refused = useRef(new Map<string, string>());

  const stop = useCallback((): void => {
    wanted.current = false;
    stopCamera(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setTorchState({ supported: false, on: false });
  }, []);

  const start = useCallback(async (how: "opened" | "tapped" = "tapped"): Promise<void> => {
    if (document.visibilityState === "hidden") {
      // Opened or allowed while another app or tab is in front: it starts when the page is back.
      resume.current = true;
      setCam("idle");
      return;
    }
    wanted.current = true;
    setMessage(null);
    setCam("starting");
    if (prompting.current) return;
    prompting.current = true;
    const gone = (): boolean => !wanted.current;
    const started = await startCamera();
    prompting.current = false;
    // Stopped, or the page left, while the prompt was open: a late "Allow" never leaves the camera on.
    if (gone()) {
      if (started.ok) stopCamera(started.stream);
      return;
    }
    if (!started.ok) {
      wanted.current = false;
      // A blocked camera opens its steps only after a tap, never on arrival.
      setCam(how === "opened" && started.reason === "blocked" ? "dismissed" : started.reason);
      return;
    }
    stream.current = started.stream;
    setTorchState({ supported: started.torch, on: false });
    const v = video.current;
    if (v) {
      v.srcObject = started.stream;
      void v.play().catch(() => undefined);
    }
    if (!decoder.current) {
      const { createDecoder } = await import("./decoder");
      const made = await createDecoder();
      if (gone()) {
        made.close();
        return;
      }
      decoder.current = made;
      setDecoderKind(made.kind);
    }
    setCam("live");
  }, []);

  // Release the camera and the decoder when the page goes away.
  useEffect(
    () => () => {
      stop();
      decoder.current?.close();
      decoder.current = null;
    },
    [stop],
  );

  // Opening the scanner asks for the camera at once: the browser's own "Allow" is the only step (human, 23 Dec).
  // Offline it stays off: awards can't be made then.
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (navigator.onLine) void start("opened");
      else setCam("idle");
    }, 0);
    return () => {
      window.clearTimeout(t);
    };
  }, [start]);

  // A hidden page never keeps the camera, nor one still being allowed: it stops, and starts again when the page is back.
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") {
        if (wanted.current) {
          resume.current = true;
          stop();
          setCam("idle");
        }
      } else if (resume.current) {
        resume.current = false;
        void start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [start, stop]);

  // DI-07: when the browser grants the camera (settings changed while the sheet is open), auto-start.
  useEffect(() => {
    const cleanup = watchCameraPermission((state) => {
      if (state === "granted" && (cam === "blocked" || cam === "dismissed")) {
        void start();
      }
    });
    return () => cleanup?.();
  }, [cam, start]);

  const verify = useCallback(
    async (ref: MemberRef): Promise<void> => {
      if (busy.current) return;
      busy.current = true;
      setChecking(true);
      try {
        const res = await verifyMemberQrAction({ shopId, ...ref });
        if (!res.ok) {
          setMessage(res.error.message);
          return;
        }
        const d = res.data;
        if (d.status === "ok") {
          setMessage(null);
          setFound({ ref, member: d, key: newId() });
        } else {
          const answer = refusalMessage(d.status, "token" in ref ? "qr" : "member_id");
          if ("token" in ref) refused.current.set(ref.token, answer);
          setMessage(answer);
        }
      } finally {
        busy.current = false;
        setChecking(false);
      }
    },
    [shopId],
  );

  // Read frames while the camera is live and no award panel is open. A check in flight only skips ticks: the loop
  // keeps its own timer, so it can't stall if React batches a check's start and end into one render (KI-96).
  const reading = cam === "live" && online && found === null;
  useEffect(() => {
    if (!reading) return;
    let timer = 0;
    let stopped = false;
    const startedAt = Date.now();
    const next = (): void => {
      timer = window.setTimeout(() => void tick(), READ_EVERY_MS);
    };
    const tick = async (): Promise<void> => {
      if (busy.current) {
        next();
        return;
      }
      const v = video.current;
      const text = v && decoder.current ? await decoder.current.read(v) : null;
      if (stopped) return;
      if (text) {
        const now = Date.now();
        const seen = last.current;
        if (!seen || seen.text !== text || now - seen.at > SAME_CODE_MS) {
          last.current = { text, at: now };
          const scan = readScanText(text);
          const known = scan.kind === "member" ? refused.current.get(scan.token) : undefined;
          if (scan.kind === "member" && awarded.current.has(scan.token)) {
            setMessage(AWARDED_AGAIN);
          } else if (known) {
            setMessage(known);
          } else if (scan.kind === "member") {
            setHint(false);
            void verify({ token: scan.token });
          } else {
            setMessage(scan.kind === "shop" ? SCAN_COPY.shopQr : SCAN_COPY.otherQr);
          }
        }
      } else if (Date.now() - startedAt > HINT_AFTER_MS) {
        setHint(true);
      }
      next();
    };
    next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [reading, verify]);

  const close = (): void => {
    setFound(null);
    last.current = null;
  };
  /** The award went through (or can't be made any more): this QR won't open the panel again here. */
  const recorded = (): void => {
    if (found && "token" in found.ref) awarded.current.add(found.ref.token);
  };
  const done = (): void => {
    recorded();
    close();
  };

  const submitTyped = (): void => {
    const id = typedMemberId(typed);
    if (!id) {
      setTypedError(SCAN_COPY.memberIdInvalid);
      setTries((n) => n + 1);
      return;
    }
    setTypedError(undefined);
    void verify({ memberId: id });
  };

  const toggleTorch = async (): Promise<void> => {
    const on = !torch.on;
    const ok = await setTorch(stream.current, on);
    setTorchState(ok ? { supported: true, on } : { supported: false, on: false });
  };

  const member = found?.member;
  const open = member?.openRequest ?? null;
  const live = cam === "live" || cam === "starting";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      <Card className="flex flex-col gap-3 p-4" data-testid="scanner">
        <div
          className="m-scan-view"
          data-state={cam}
          data-decoder={decoderKind ?? undefined}
          data-testid="scanner-view"
        >
          <video
            ref={video}
            muted
            playsInline
            aria-hidden="true"
            // Hidden by opacity, never `visibility: hidden`: WebKit never loads a stream attached to a
            // visibility-hidden video, even once it shows (KI-96, C-114).
            className={live ? undefined : "opacity-0"}
          />
          {cam === "live" ? (
            <div className="m-scan-frame" aria-hidden="true">
              {reading ? <span className="m-scan-line" /> : null}
            </div>
          ) : (
            <div className="text-ivory absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <Icon
                icon={cam === "blocked" || cam === "unavailable" ? CameraOff : Camera}
                size={32}
              />
              <p className="text-body max-w-sm" data-testid="scanner-explainer">
                {cam === "dismissed"
                  ? SCAN_COPY.denied
                  : cam === "unavailable"
                    ? SCAN_COPY.noCamera
                    : cam === "blocked"
                      ? SCAN_COPY.blocked
                      : cam === "starting"
                        ? SCAN_COPY.asking
                        : SCAN_COPY.explainer}
              </p>
            </div>
          )}
          {cam === "live" && (checking || hint) ? (
            <p className="m-scan-note text-small" aria-hidden="true">
              {checking ? "Checking the member card…" : "Can't read it? See the tips below."}
            </p>
          ) : null}
        </div>
        <CameraBlockedSheet
          open={cam === "blocked"}
          onTryAgain={() => void start()}
          onReload={() => {
            window.location.reload();
          }}
          onClose={() => {
            setCam("idle");
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          {live ? (
            <Button
              variant="ghost"
              size={46}
              icon={<Icon icon={CameraOff} size={18} />}
              onClick={() => {
                stop();
                setCam("idle");
                setHint(false);
              }}
              data-testid="scanner-stop"
            >
              Stop camera
            </Button>
          ) : (
            <Button
              size={46}
              icon={<Icon icon={Camera} size={18} />}
              onClick={() => void start()}
              disabled={!online || cam === "blocked"}
              data-testid="scanner-start"
            >
              {cam === "dismissed" ? "Try the camera again" : "Start camera"}
            </Button>
          )}
          {torch.supported && cam === "live" ? (
            <IconButton
              icon={Flashlight}
              label="Torch"
              pressed={torch.on}
              onPressedChange={() => void toggleTorch()}
              data-testid="scanner-torch"
            />
          ) : null}
        </div>
        <div aria-live="polite" className="flex flex-col gap-2">
          {!online ? (
            <p
              className="text-small text-ink-2 flex items-center gap-2"
              data-testid="scanner-offline"
            >
              <Icon icon={WifiOff} size={16} />
              {SCAN_COPY.offline}
            </p>
          ) : null}
          {message ? (
            <p className="text-small text-danger font-semibold" data-testid="scanner-message">
              {message}
            </p>
          ) : null}
          {hint && cam === "live" ? (
            <p className="text-small text-ink-2" data-testid="scanner-hint">
              Ask the customer to turn their screen brightness up and hold the card still, 15 to 25
              cm away{torch.supported ? ", or turn on the torch" : ""}. You can also type the member
              ID.
            </p>
          ) : null}
        </div>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-h3">Type a member ID</h2>
        <p className="text-small text-ink-2">
          For a customer without signal: their card shows the member ID even offline.
        </p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submitTyped();
          }}
          data-testid="scanner-manual"
        >
          <TextField
            label="Member ID"
            name="memberId"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="K7Q-42M"
            value={typed}
            onChange={(e) => {
              const v = e.target.value.trim();
              if (MEMBER_ID_TYPING.test(v)) {
                setTyped(v.toUpperCase());
                setTypedError(undefined);
              }
            }}
            hint={SCAN_COPY.memberIdHint}
            error={typedError}
            errorKey={tries}
          />
          <Button
            type="submit"
            variant="orbit"
            icon={<Icon icon={Search} size={18} />}
            loading={checking && cam !== "live"}
            disabled={!online}
            data-testid="scanner-find"
          >
            Find member
          </Button>
        </form>
      </Card>
      <Overlay
        open={found !== null}
        onClose={close}
        title={open ? "Request waiting" : "Award gold"}
        description={member ? `${member.name} · ${member.memberId}` : undefined}
        historyBack
      >
        {found && member && open ? (
          <div className="flex flex-col gap-4" data-testid="scanner-open-request">
            {open.awaitingOwner && role !== "owner" ? (
              <p className="text-body">
                {member.name} has an award waiting for the owner&apos;s approval. The owner can
                approve it on the Requests page.
              </p>
            ) : (
              <>
                <p className="text-body">
                  {member.name} already asked for gold. Approve that request instead, so the visit
                  is only counted once.
                </p>
                <TransitionLink
                  href={requestHref(open)}
                  className={buttonClasses({ block: true })}
                  data-testid="scanner-open-request-link"
                >
                  Open their request
                </TransitionLink>
              </>
            )}
          </div>
        ) : found && member ? (
          <ApproveForm
            key={found.key}
            shopId={shopId}
            row={scanRow(member, preview.versions, new Date(), country)}
            streak={member.streak}
            preview={preview}
            pad={!desktop}
            onDone={done}
            onRecorded={recorded}
            award={(input) =>
              scanAwardAction({ shopId, member: found.ref, idempotencyKey: found.key, ...input })
            }
            onOpenRequest={(requestId) => {
              toast(`${member.name} already asked for gold: approve that request.`, "info");
              void leaveSheets().then(() => {
                router.push(`/dashboard/requests?approve=${requestId}`);
              });
            }}
          />
        ) : null}
        {member ? (
          <section className="mt-6 flex flex-col gap-3" data-testid="scanner-offer">
            <h3 className="text-h3">Using an offer?</h3>
            <ConfirmCodeForm shopId={shopId} kind="offer" memberId={member.memberId} />
          </section>
        ) : null}
      </Overlay>
    </div>
  );
}
