"use client";

import { MapPin } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { joinIds } from "@/components/ui/field";
import { Icon } from "@/components/ui/Icon";
import type { LngLat } from "@/lib/geo";
import { MAP_TILES, panBy, roundLngLat, tilesFor } from "@/lib/map-tiles";

/** Arrow keys move the pin this many map pixels (Shift: four times as far); ~1.2 m a pixel at z17 in the UK. */
const KEY_STEP = 12;
const T = MAP_TILES.tileSize;

/**
 * The location pin (P2-05, PRODUCT §14 "adjustable map pin"): a street map that drags under a pin fixed at the
 * centre, so the pin lands where the owner lets go. Arrow keys move it too. OpenStreetMap tiles (DECISIONS 1 Dec;
 * CSP allows the origin only on MAP_PAGE_PATHS) with the attribution OSM asks for. While dragging, only the tile
 * layer's transform changes (composite-only); the centre is committed on release. If a tile fails to load, the map
 * shows the plain surface and the pin still works.
 */
export function PinMap({
  centre,
  onMove,
  label,
  testId = "pin-map",
  disabled = false,
  errorId,
}: {
  centre: LngLat;
  onMove: (centre: LngLat) => void;
  /** The map's accessible name, e.g. "Your shop's location". */
  label: string;
  testId?: string;
  /** True while the plan pauses edits (PlanLock): the map shows the saved pin and doesn't move. */
  disabled?: boolean;
  /** The id of the error shown for the pin, while there is one. */
  errorId?: string | undefined;
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const hintId = useId();
  const z = MAP_TILES.zoom;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = (): void => {
      const r = el.getBoundingClientRect();
      setSize((s) =>
        s && s.w === Math.round(r.width) && s.h === Math.round(r.height)
          ? s
          : { w: Math.round(r.width), h: Math.round(r.height) },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // One tile of overscan on every side, so a drag never uncovers an empty edge before release.
  const tiles = useMemo(
    () => (size ? tilesFor(centre, z, size.w + 2 * T, size.h + 2 * T) : []),
    [centre, size, z],
  );

  const setOffset = (dx: number, dy: number): void => {
    if (layer.current)
      layer.current.style.transform = `translate3d(${String(dx)}px, ${String(dy)}px, 0)`;
  };

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    // One pointer at a time: a second finger never makes the map jump.
    if (disabled || drag.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
    setDragging(true);
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    d.dx = e.clientX - d.x;
    d.dy = e.clientY - d.y;
    setOffset(d.dx, d.dy);
  }
  function endDrag(e: React.PointerEvent<HTMLDivElement>, commit: boolean): void {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    setOffset(0, 0);
    if (commit && (d.dx !== 0 || d.dy !== 0)) onMove(roundLngLat(panBy(centre, z, d.dx, d.dy)));
  }
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    // The pin moves the way the arrow points, so the map moves the other way.
    const move: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const m = move[e.key];
    if (disabled || !m) return;
    e.preventDefault();
    onMove(roundLngLat(panBy(centre, z, m[0], m[1])));
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={box}
        role="application"
        aria-roledescription="map"
        aria-label={label}
        aria-describedby={joinIds(errorId, !disabled && hintId)}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? undefined : 0}
        className="bg-surface-2 border-line relative h-60 touch-none overflow-hidden rounded-2xl border select-none focus-visible:outline-2 focus-visible:outline-offset-2 sm:h-72"
        style={{ cursor: disabled ? "default" : dragging ? "grabbing" : "grab" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => {
          endDrag(e, true);
        }}
        onPointerCancel={(e) => {
          endDrag(e, false);
        }}
        onKeyDown={onKeyDown}
        data-testid={testId}
        data-lat={centre.lat}
        data-lng={centre.lng}
      >
        <div ref={layer} className="absolute inset-0 will-change-transform" aria-hidden="true">
          {tiles.map((t) => (
            // Map tiles are fixed-size third-party PNGs, not optimisable assets.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={t.key}
              src={t.url}
              alt=""
              width={T}
              height={T}
              draggable={false}
              decoding="async"
              className="pointer-events-none absolute max-w-none"
              style={{ left: t.left - T, top: t.top - T }}
              onError={(e) => {
                e.currentTarget.style.visibility = "hidden";
              }}
            />
          ))}
        </div>
        {/* The pin's point sits on the centre; it lifts a little while the map moves under it. */}
        {/* Inline transform and a molten.css class, not Tailwind's translate/duration utilities: those register
            --tw-* properties on every element (check:bundle, REGISTERED_PROPERTIES). */}
        <span
          className="text-gold-deep pointer-events-none absolute top-1/2 left-1/2 drop-shadow-md"
          style={{ transform: "translate(-50%, -100%)" }}
          aria-hidden="true"
        >
          <span
            className="m-pin-lift block"
            style={{ transform: dragging ? "translateY(-6px)" : undefined }}
          >
            <Icon icon={MapPin} size={32} />
          </span>
        </span>
        <a
          href={MAP_TILES.attributionUrl}
          target="_blank"
          rel="noopener noreferrer"
          // 44 px to tap, the caption's own size to look at.
          className="text-caption text-ink-2 absolute right-0 bottom-0 flex h-11 items-end"
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          data-testid="pin-map-attribution"
        >
          <span className="bg-pearl/85 rounded-tl-lg px-2 py-0.5">{MAP_TILES.attribution}</span>
        </a>
      </div>
      {disabled ? null : (
        <p id={hintId} className="text-small text-ink-2">
          Drag the map, or use the arrow keys, until the pin is on your front door.
        </p>
      )}
    </div>
  );
}
