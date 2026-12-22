/**
 * The scanner's camera (P2-02, DI-07): the back camera where there is one, no audio. `startCamera` turns every
 * failure into one of three answers the page can explain: `blocked` (the browser's site setting refuses the camera;
 * the sheet shows how to allow it), `dismissed` (the person closed the prompt without choosing Block; re-asking is
 * possible), and `unavailable` (no camera, in use elsewhere, or no camera API at all).
 */

import { classifyDenial } from "./camera-permission";

export type CameraStart =
  | { ok: true; stream: MediaStream; torch: boolean }
  | { ok: false; reason: "blocked" | "dismissed" | "unavailable" };

const DENIED = new Set(["NotAllowedError", "SecurityError", "PermissionDeniedError"]);

type TorchCaps = MediaTrackCapabilities & { torch?: boolean };
/** The DOM types say these always exist; outside a secure context (or in older Firefox) they don't. */
type MaybeMedia = { getUserMedia?: MediaDevices["getUserMedia"] } | undefined;
type MaybeCaps = { getCapabilities?: () => TorchCaps };

export async function startCamera(): Promise<CameraStart> {
  const media = (
    typeof navigator === "undefined" ? undefined : navigator.mediaDevices
  ) as MaybeMedia;
  if (!media?.getUserMedia) return { ok: false, reason: "unavailable" };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    const track = stream.getVideoTracks()[0];
    const caps = (track as MaybeCaps | undefined)?.getCapabilities?.() ?? {};
    return { ok: true, stream, torch: caps.torch === true };
  } catch (err) {
    const name = err instanceof Error || err instanceof DOMException ? err.name : "";
    if (!DENIED.has(name)) return { ok: false, reason: "unavailable" };
    const denial = await classifyDenial();
    return { ok: false, reason: denial === "denied" ? "blocked" : "dismissed" };
  }
}

export function stopCamera(stream: MediaStream | null): void {
  for (const t of stream?.getTracks() ?? []) t.stop();
}

/** Torch on or off; false when the track refuses (the toggle then hides). */
export async function setTorch(stream: MediaStream | null, on: boolean): Promise<boolean> {
  const track = stream?.getVideoTracks()[0];
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
    return true;
  } catch {
    return false;
  }
}
