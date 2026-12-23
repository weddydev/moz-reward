"use client";

import { ArrowRight, Camera, CameraOff, Flashlight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { setTorch, startCamera, stopCamera } from "./camera";
import { watchCameraPermission } from "./camera-permission";
import { CameraBlockedSheet } from "./CameraBlockedSheet";
import {
  CUSTOMER_SCAN_COPY,
  customerScanResult,
  SHOP_CODE_TYPING,
  typedShopPath,
} from "./customer-scan";
import type { Decoder } from "./decoder";
import "./scan.css";

type Cam = "idle" | "starting" | "live" | "blocked" | "dismissed" | "unavailable";

/** How often a frame is read while the camera is live (the same pace as the staff scanner). */
const READ_EVERY_MS = 150;
/** The same unusable code isn't answered again for this long (the camera sees it many times a second). */
const SAME_CODE_MS = 3_000;

/**
 * The customer's scanner (fix-qa-1212 Customer 7, PRODUCT §3): point the camera at a shop's entry QR and that shop's
 * page opens here, or type the shop code. Same camera and decoder as the staff scanner (P2-02): the browser asks
 * for the camera when the page opens; it stops when the page is hidden, and the decoder (native BarcodeDetector, else the jsQR worker)
 * loads on first use. Nothing is sent anywhere while scanning: a shop QR is a link on this site.
 */
export function CustomerScanner(): React.JSX.Element {
  const router = useRouter();
  const [cam, setCam] = useState<Cam>("starting");
  const [torch, setTorchState] = useState<{ supported: boolean; on: boolean }>({
    supported: false,
    on: false,
  });
  const [message, setMessage] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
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
      // Not awaited: `play()` settles on the first frame, which a busy device can be slow to draw (KI-95).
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

  useEffect(
    () => () => {
      stop();
      decoder.current?.close();
      decoder.current = null;
    },
    [stop],
  );

  // Opening the scanner asks for the camera at once: the browser's own "Allow" is the only step (human, 23 Dec).
  useEffect(() => {
    const t = window.setTimeout(() => void start("opened"), 0);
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

  const open = useCallback(
    (path: string): void => {
      setOpening(true);
      stop();
      router.push(path);
    },
    [router, stop],
  );

  const reading = cam === "live" && !opening;
  useEffect(() => {
    if (!reading) return;
    let timer = 0;
    let stopped = false;
    const next = (): void => {
      timer = window.setTimeout(() => void tick(), READ_EVERY_MS);
    };
    const tick = async (): Promise<void> => {
      const v = video.current;
      const text = v && decoder.current ? await decoder.current.read(v) : null;
      if (stopped) return;
      if (text) {
        const now = Date.now();
        const seen = last.current;
        if (!seen || seen.text !== text || now - seen.at > SAME_CODE_MS) {
          last.current = { text, at: now };
          const scan = customerScanResult(text);
          if (scan.kind === "open") {
            open(scan.path);
            return;
          }
          setMessage(scan.text);
        }
      }
      next();
    };
    next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [reading, open]);

  const submitTyped = (): void => {
    const path = typedShopPath(typed);
    if (!path) {
      setTypedError(CUSTOMER_SCAN_COPY.codeInvalid);
      setTries((n) => n + 1);
      return;
    }
    setTypedError(undefined);
    open(path);
  };

  const toggleTorch = async (): Promise<void> => {
    const on = !torch.on;
    const ok = await setTorch(stream.current, on);
    setTorchState(ok ? { supported: true, on } : { supported: false, on: false });
  };

  const live = cam === "live" || cam === "starting";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      <Card className="flex flex-col gap-3 p-4" data-testid="customer-scanner">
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
            // visibility-hidden video (KI-96, C-114).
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
                  ? CUSTOMER_SCAN_COPY.denied
                  : cam === "unavailable"
                    ? CUSTOMER_SCAN_COPY.noCamera
                    : cam === "blocked"
                      ? CUSTOMER_SCAN_COPY.blocked
                      : cam === "starting"
                        ? CUSTOMER_SCAN_COPY.asking
                        : CUSTOMER_SCAN_COPY.explainer}
              </p>
            </div>
          )}
          {opening ? (
            <p className="m-scan-note text-small" aria-hidden="true">
              Opening the shop…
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
              disabled={cam === "blocked"}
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
        <div aria-live="polite">
          {message ? (
            <p className="text-small text-danger font-semibold" data-testid="scanner-message">
              {message}
            </p>
          ) : null}
        </div>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-h3">Enter shop code</h2>
        <p className="text-small text-ink-2">
          No camera to hand? Every shop&rsquo;s code is printed under its QR.
        </p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submitTyped();
          }}
          data-testid="scanner-code"
        >
          <TextField
            label="Shop code"
            name="shopCode"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="BREW42"
            value={typed}
            onChange={(e) => {
              const v = e.target.value;
              if (SHOP_CODE_TYPING.test(v)) {
                setTyped(v.toUpperCase());
                setTypedError(undefined);
              }
            }}
            hint={CUSTOMER_SCAN_COPY.codeHint}
            error={typedError}
            errorKey={tries}
          />
          <Button
            type="submit"
            variant="orbit"
            icon={<Icon icon={ArrowRight} size={18} />}
            loading={opening && cam !== "live"}
            data-testid="scanner-open"
          >
            Open shop
          </Button>
        </form>
      </Card>
    </div>
  );
}
